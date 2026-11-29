import { AdminAppealList, AdminAppealsQuery, AppealDecisionRequest } from '@mjk/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { writeAudit } from '../../audit.ts';
import { enqueueMailModeration } from '../../mail/payloads.ts';
import { type AdminMount, requireAdmin } from '../admin.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { parseParam, parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';
import { actionsWhere } from './actions.ts';
import { type NoticeRow, noticePage, toListItem } from './notices.ts';

// The appeals (P3c; A§13.1, DSA Art. 20), admin only: GET /api/admin/appeals and
// POST /api/admin/appeals/:id/decision. An appeal is a `notice` row of category `appeal` whose target is the
// moderation action or the notice it contests. Granting one changes nothing by itself: the admin follows it
// with POST /actions (`restore` or `unban`), which has its own audit row.

export const mountAppeals: AdminMount = (admin, { db }) => {
  admin.get('/appeals', async (c) => {
    requireAdmin(c);
    const q = parseQuery(c, AdminAppealsQuery);
    const page = await noticePage(db, { appeals: true, state: q.state, cursor: q.cursor, limit: q.limit });

    // The contested things, fetched once for the page; one that is gone (purged) is null.
    const ids = (kind: string) => page.rows.filter((r) => r.target_kind === kind).map((r) => r.target_id);
    const actions = new Map(
      (await actionsWhere(db, sql`a.id = ANY(${ids('moderation_action')}::uuid[])`)).map((a) => [a.id, a]),
    );
    const notices = new Map(
      (
        await sql<NoticeRow>`
          SELECT n.id, n.category, n.target_kind, n.target_id, n.explanation, n.received_at, n.decision, n.decided_at,
                 GREATEST(0, floor(extract(epoch FROM now() - n.received_at)))::int AS age_s,
                 '' AS received_key, NULL AS decided_key
            FROM notice n WHERE n.id = ANY(${ids('notice')}::uuid[]) AND n.category <> 'appeal'`.execute(db)
      ).rows.map((n) => [n.id, toListItem(n)]),
    );
    const items = page.rows.map((r) => ({
      id: r.id,
      target_kind: r.target_kind as 'moderation_action' | 'notice',
      target_id: r.target_id,
      explanation: r.explanation,
      received_at: r.received_at.toISOString(),
      age_s: r.age_s,
      decision: r.decision as 'appeal_granted' | 'appeal_denied' | null,
      decided_at: r.decided_at?.toISOString() ?? null,
      original: (r.target_kind === 'notice' ? notices.get(r.target_id) : actions.get(r.target_id)) ?? null,
    }));
    return sendJson(c, AdminAppealList, { items, next_cursor: page.next }, CACHE_PRIVATE);
  });

  admin.post('/appeals/:id/decision', async (c) => {
    const staff = requireAdmin(c);
    const id = parseParam('id', c.req.param('id'), z.uuid());
    const { decision } = await readJson(c, AppealDecisionRequest);
    await db.transaction().execute(async (trx) => {
      const n = await trx
        .selectFrom('notice')
        .select(['category', 'decision'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (n === undefined || n.category !== 'appeal') throw new ApiError('not_found');
      if (n.decision !== null) throw new ApiError('conflict');
      await trx.updateTable('notice').set({ decision, decided_at: sql<Date>`now()` }).where('id', '=', id).execute();
      await enqueueMailModeration(trx, { mail: 'appeal_decision', id });
      await writeAudit(trx, {
        actorId: staff.user.id,
        actorKind: staff.user.role,
        action: 'appeal.decide',
        targetKind: 'notice',
        targetId: id,
        detail: { decision },
      });
    });
    c.header('Cache-Control', CACHE_PRIVATE);
    return c.body(null, 204);
  });
};
