import { AppealAccepted, AppealRequest, SOR_TYPES } from '@mjk/contracts';
import { sql } from 'kysely';
import { BUCKETS, enforce, hitIp } from '../../auth/limiter.ts';
import { appealOpen, verifyReference } from '../../moderation/reference.ts';
import type { ApiApp, ApiDeps } from '../app.ts';
import { readStrict } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { sendJson } from '../respond.ts';

// An appeal (DSA art. 20, A§13.1, A§14; P3c): POST /appeals, public host only, no session: the signed reference of
// a statement of reasons or a decision mail is the secret. A bad reference, a missing row, a type with no
// statement, an undecided notice, an appeal's own reference and a closed window are all one 422 `["reference"]`.
// The window is judged on the database's clock against the row's own time. A second appeal of the same target
// hits `notice_appeal_once`: 409. Nothing here logs.

const invalid = () => new ApiError('invalid', ['reference']);

export function mountAppeals(v1: ApiApp, deps: ApiDeps): void {
  const { db, keys } = deps;
  if (keys === undefined) throw new Error('appeals need keys');

  v1.post('/appeals', async (c) => {
    const body = await readStrict(c, AppealRequest);
    enforce(deps.logger, BUCKETS.noticePrefixDay, await hitIp(db, BUCKETS.noticePrefixDay, c.var.client));
    const ref = verifyReference(keys, body.reference);
    if (ref === null) throw invalid();
    const row =
      ref.kind === 'action'
        ? await db
            .selectFrom('moderation_action')
            .select(['created_at as at', sql<Date>`now()`.as('now')])
            .where('id', '=', ref.id)
            .where('type', 'in', SOR_TYPES)
            .executeTakeFirst()
        : await db
            .selectFrom('notice')
            .select(['decided_at as at', sql<Date>`now()`.as('now')])
            .where('id', '=', ref.id)
            .where('category', '<>', 'appeal')
            .where('decided_at', 'is not', null)
            .executeTakeFirst();
    if (row?.at == null || !appealOpen(row.at, row.now)) throw invalid();
    try {
      await db
        .insertInto('notice')
        .values({
          target_kind: ref.kind === 'action' ? 'moderation_action' : 'notice',
          target_id: ref.id,
          category: 'appeal',
          explanation: body.explanation,
          locale: body.locale,
        })
        .execute();
    } catch (err) {
      const e = err as { code?: unknown; constraint?: unknown };
      if (e.code === '23505' && e.constraint === 'notice_appeal_once') throw new ApiError('conflict');
      throw err;
    }
    return sendJson(c, AppealAccepted, {}, CACHE_PRIVATE, 202);
  });
}
