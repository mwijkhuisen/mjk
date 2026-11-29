import {
  ActionResult,
  type AdminNoticeDetail,
  AdminNoticeDetail as AdminNoticeDetailContract,
  AdminNoticeList,
  type AdminNoticeListItem,
  AdminNoticesQuery,
  type AdminTarget,
  NoticeDecisionRequest,
  SOR_TYPES,
} from '@mjk/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { writeAudit } from '../../audit.ts';
import type { Db } from '../../db/kysely.ts';
import { enqueueMailModeration } from '../../mail/payloads.ts';
import { type AdminMount, requireStaff } from '../admin.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { parseParam, parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';
import { actionsWhere, takeActionOrThrow } from './actions.ts';

// The notice queue (P3c; A§8 `notice`, A§13.1, A§14): GET /api/admin/notices, GET /api/admin/notices/:id and
// POST /api/admin/notices/:id/decision. An appeal is a notice row too, but never listed or decided here
// (appeals.ts, admin only). A decision is no action, an action taken now, or an action already taken on the same
// item (`action_id`: a second notice about a review that the first one's action removed). Clocks are the database's;
// timestamps in a cursor keep their microseconds.

const TS_FORMAT = `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`;
const UUID = z.uuid();

/** A page position: the state it belongs to, the sort key at microsecond precision, and the row's id. */
const PageCursor = z.strictObject({
  s: z.enum(['open', 'decided']),
  // A real instant, not only its shape: PostgreSQL logs the value of a failed ::timestamptz cast (CLAUDE.md). It
  // has no year 0, which Node's Date round-trips, so the year is at least 0001 (P3c security review L2).
  t: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/)
    .refine((t) => {
      if (t.startsWith('0000')) return false;
      const d = new Date(`${t.slice(0, 23)}Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString() === `${t.slice(0, 23)}Z`;
    }),
  i: z.uuid(),
});
type PageCursor = z.infer<typeof PageCursor>;

const encodeCursor = (c: PageCursor): string => Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');

function decodeCursor(text: string, state: PageCursor['s']): PageCursor {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
  } catch {
    throw new ApiError('bad_request', ['cursor']);
  }
  const parsed = PageCursor.safeParse(value);
  if (!parsed.success || parsed.data.s !== state) throw new ApiError('bad_request', ['cursor']);
  return parsed.data;
}

export type NoticeRow = {
  id: string;
  category: string;
  target_kind: string;
  target_id: string;
  explanation: string;
  received_at: Date;
  decision: string | null;
  decided_at: Date | null;
  age_s: number;
  received_key: string;
  decided_key: string | null;
};

const NOTICE_COLUMNS = sql`
  n.id, n.category, n.target_kind, n.target_id, n.explanation, n.received_at, n.decision, n.decided_at,
  GREATEST(0, floor(extract(epoch FROM now() - n.received_at)))::int AS age_s,
  to_char(n.received_at AT TIME ZONE 'UTC', ${TS_FORMAT}::text) AS received_key,
  to_char(n.decided_at AT TIME ZONE 'UTC', ${TS_FORMAT}::text) AS decided_key`;

/** One page of notices (`appeals`: the appeal rows; else every other one), open oldest first, decided newest first. */
export async function noticePage(
  db: Db,
  q: { appeals: boolean; state: 'open' | 'decided'; cursor: string | undefined; limit: number },
): Promise<{ rows: NoticeRow[]; next: string | null }> {
  const open = q.state === 'open';
  const at = q.cursor === undefined ? undefined : decodeCursor(q.cursor, q.state);
  const key = open ? sql`n.received_at` : sql`n.decided_at`;
  const after =
    at === undefined
      ? sql`TRUE`
      : open
        ? sql`(n.received_at, n.id) > (${at.t}::timestamptz, ${at.i}::uuid)`
        : sql`(n.decided_at, n.id) < (${at.t}::timestamptz, ${at.i}::uuid)`;
  const rows = (
    await sql<NoticeRow>`
      SELECT ${NOTICE_COLUMNS} FROM notice n
       WHERE ${q.appeals ? sql`n.category = 'appeal'` : sql`n.category <> 'appeal'`}
         AND ${open ? sql`n.decision IS NULL` : sql`n.decision IS NOT NULL`}
         AND ${after}
       ORDER BY ${key} ${open ? sql`ASC` : sql`DESC`}, n.id ${open ? sql`ASC` : sql`DESC`}
       LIMIT ${q.limit + 1}`.execute(db)
  ).rows;
  const last = rows[q.limit - 1];
  const t = open ? last?.received_key : last?.decided_key;
  const next =
    rows.length > q.limit && last !== undefined && t != null ? encodeCursor({ s: q.state, t, i: last.id }) : null;
  return { rows: rows.slice(0, q.limit), next };
}

export function toListItem(r: NoticeRow): AdminNoticeListItem {
  const threat = r.category === 'threat';
  const csam = r.category === 'csam';
  return {
    id: r.id,
    category: r.category as AdminNoticeListItem['category'],
    target_kind: r.target_kind as AdminNoticeListItem['target_kind'],
    target_id: r.target_id,
    received_at: r.received_at.toISOString(),
    age_s: r.age_s,
    urgent: threat || csam,
    runbook: threat ? 'art18' : csam ? 'csam' : null,
    decision: r.decision as AdminNoticeListItem['decision'],
  };
}

/** The reported target as it stands now, plus the review's body as it was when the notice came in. */
async function targetOf(db: Db, n: { id: string; target_kind: string; target_id: string }): Promise<AdminTarget> {
  switch (n.target_kind) {
    case 'review': {
      const r = await db
        .selectFrom('review as r')
        .innerJoin('museum as m', 'm.id', 'r.museum_id')
        .leftJoin('app_user as u', 'u.id', 'r.user_id')
        .select([
          'r.id',
          'r.state',
          'r.museum_id',
          'r.user_id',
          'm.name as museum_name',
          'r.rating',
          'r.body',
          'u.status as author_status',
          'u.handle as author_handle',
        ])
        .where('r.id', '=', n.target_id)
        .executeTakeFirst();
      if (r === undefined) return { kind: 'gone' };
      // What an edit replaced is kept in review_revision, stamped with the edit's time: the text in force at T is
      // the earliest revision made after T, or the current text when there is none.
      const rev = await db
        .selectFrom('review_revision')
        .select('body')
        .where('review_id', '=', n.target_id)
        .where('created_at', '>', (eb) => eb.selectFrom('notice').select('received_at').where('id', '=', n.id))
        .orderBy('created_at')
        .orderBy('id')
        .limit(1)
        .executeTakeFirst();
      return {
        kind: 'review',
        id: r.id,
        state: r.state as 'visible' | 'removed',
        museum_id: r.museum_id,
        museum_name: r.museum_name,
        user_id: r.user_id,
        author_handle: r.author_status === 'active' ? r.author_handle : null,
        rating: r.rating,
        body: r.body,
        reported_body: rev === undefined || rev.body === r.body ? null : rev.body,
        edited_after_notice: rev !== undefined,
      };
    }
    case 'media': {
      const m = await db
        .selectFrom('media')
        .select(['id', 'state', 'review_id', 'user_id', 'public_key', 'width', 'height'])
        .where('id', '=', n.target_id)
        .executeTakeFirst();
      return m === undefined ? { kind: 'gone' } : { kind: 'media', ...m };
    }
    case 'profile': {
      const u = await db
        .selectFrom('app_user')
        .select(['handle', 'display_name', 'profile_restricted_at'])
        .where('id', '=', n.target_id)
        .where('status', '<>', 'deleted')
        .executeTakeFirst();
      return u === undefined
        ? { kind: 'gone' }
        : {
            kind: 'profile',
            user_id: n.target_id,
            handle: u.handle,
            display_name: u.display_name,
            restricted: u.profile_restricted_at !== null,
          };
    }
    default:
      return { kind: 'gone' };
  }
}

/** The member a notice's target belongs to (a review's or a photo's author, a profile's member), or null. */
async function ownerOf(db: Db, kind: string, id: string): Promise<string | null> {
  if (kind === 'profile') return id;
  const table = kind === 'review' ? 'review' : kind === 'media' ? 'media' : undefined;
  if (table === undefined) return null;
  const row = await db.selectFrom(table).select('user_id').where('id', '=', id).executeTakeFirst();
  return row?.user_id ?? null;
}

export const mountNotices: AdminMount = (admin, { db }) => {
  admin.get('/notices', async (c) => {
    requireStaff(c);
    const q = parseQuery(c, AdminNoticesQuery);
    const page = await noticePage(db, { appeals: false, state: q.state, cursor: q.cursor, limit: q.limit });
    return sendJson(c, AdminNoticeList, { items: page.rows.map(toListItem), next_cursor: page.next }, CACHE_PRIVATE);
  });

  admin.get('/notices/:id', async (c) => {
    requireStaff(c);
    const id = parseParam('id', c.req.param('id'), UUID);
    const row = (
      await sql<NoticeRow & { notifier_name: string | null; notifier_email: string | null; locale: 'nl' | 'en' }>`
        SELECT ${NOTICE_COLUMNS}, n.notifier_name, n.notifier_email, n.locale
          FROM notice n WHERE n.id = ${id}::uuid AND n.category <> 'appeal'`.execute(db)
    ).rows[0];
    if (row === undefined) throw new ApiError('not_found');
    const detail: AdminNoticeDetail = {
      ...toListItem(row),
      explanation: row.explanation,
      notifier_name: row.notifier_name,
      notifier_email: row.notifier_email,
      locale: row.locale,
      decided_at: row.decided_at?.toISOString() ?? null,
      target: await targetOf(db, row),
      actions: await actionsWhere(db, sql`a.notice_id = ${id}::uuid`),
    };
    return sendJson(c, AdminNoticeDetailContract, detail, CACHE_PRIVATE);
  });

  admin.post('/notices/:id/decision', async (c) => {
    const staff = requireStaff(c);
    const id = parseParam('id', c.req.param('id'), UUID);
    const body = await readJson(c, NoticeDecisionRequest);
    const actor = { id: staff.user.id, role: staff.user.role };
    const result = await db.transaction().execute(async (trx) => {
      // The lock first: a second moderator's decision waits here and then sees the first one's.
      const n = await trx
        .selectFrom('notice')
        .select(['category', 'decision', 'notifier_email', 'target_kind', 'target_id'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (n === undefined || n.category === 'appeal') throw new ApiError('not_found');
      if (n.decision !== null) throw new ApiError('conflict');
      // Nobody decides a notice about their own content or profile, `no_action` included (P3c security review L1).
      if ((await ownerOf(trx, n.target_kind, n.target_id)) === actor.id) throw new ApiError('conflict');
      let taken: Awaited<ReturnType<typeof takeActionOrThrow>> | undefined;
      let actionId: string | null = null;
      if (body.decision === 'action_taken' && body.action_id !== undefined) {
        // An action already taken on this item (for an earlier notice, say): no new action, the same decision mail.
        actionId = body.action_id;
        const ok = await trx
          .selectFrom('moderation_action')
          .select('id')
          .where('id', '=', actionId)
          .where('type', 'in', [...SOR_TYPES])
          .where((eb) =>
            eb.or([
              eb.and([eb('target_kind', '=', n.target_kind), eb('target_id', '=', n.target_id)]),
              ...(n.target_kind === 'profile'
                ? [eb.and([eb('target_kind', '=', 'user'), eb('target_id', '=', n.target_id)])]
                : []),
            ]),
          )
          .executeTakeFirst();
        if (ok === undefined) throw new ApiError('invalid', ['action_id']);
      } else if (body.decision === 'action_taken' && body.action !== undefined) {
        taken = await takeActionOrThrow(trx, actor, { ...body.action, noticeId: id });
        actionId = taken.actionId;
      }
      await trx
        .updateTable('notice')
        .set({ decision: body.decision, decided_at: sql<Date>`now()` })
        .where('id', '=', id)
        .execute();
      if (n.notifier_email !== null) await enqueueMailModeration(trx, { mail: 'decision', id });
      await writeAudit(trx, {
        actorId: actor.id,
        actorKind: actor.role,
        action: 'notice.decide',
        targetKind: 'notice',
        targetId: id,
        detail: { decision: body.decision, action_id: actionId },
      });
      return taken?.result;
    });
    if (result === undefined) {
      c.header('Cache-Control', CACHE_PRIVATE);
      return c.body(null, 204);
    }
    return sendJson(c, ActionResult, result, CACHE_PRIVATE);
  });
};
