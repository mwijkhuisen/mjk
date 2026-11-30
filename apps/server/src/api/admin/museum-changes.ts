import {
  AdminChangeApply,
  type AdminChangeItem,
  AdminChangeList,
  AdminChangeQuery,
  AdminChangeReject,
  ChangeValue,
} from '@mjk/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { todayAmsterdam } from '../../admin/dates.ts';
import type { Db } from '../../db/kysely.ts';
import { applyChange, type PresenceChoice, rejectChange } from '../../museums/review.ts';
import { type AdminMount, requireStaff } from '../admin.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { parseParam, parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';
import { actorOf, DATE_FLOOR, inTx } from './museums.ts';

// The change queue (P3c PR 3; A§7.4, A§14): the sync's field news and members' reports that wait for a decision,
// oldest first (museum_change ids are uuidv7, so the id is both the order and the cursor). Applying or rejecting
// calls the CLI's `applyChange` and `rejectChange` (museums/review.ts): the same code applies a report's value as
// `admin museum flag|price|…` writes it, and each call writes one audit row there. The reporter's handle and
// note are for staff only; the note is plain text.

/** The answer of apply and reject: what became of the change (a kept presence change is `rejected`). */
const ChangeDone = z.strictObject({ outcome: z.enum(['applied', 'rejected']) });

/** `old` and `new` are jsonb of every shape the sync writes: a scalar or a small string array travels as it is, any
 * other value (coordinates, a link) as its JSON text. */
function asChangeValue(v: unknown): ChangeValue {
  const direct = ChangeValue.safeParse(v);
  if (direct.success) return direct.data;
  return (JSON.stringify(v) ?? 'null').slice(0, 500);
}

/** Pending changes as queue items, oldest first; `where` narrows (an origin, a run), `after` is the id cursor. */
export async function pendingItems(
  db: Db,
  o: { origin?: string | undefined; runId?: string | undefined; after?: string | undefined; limit: number },
): Promise<AdminChangeItem[]> {
  let q = db
    .selectFrom('museum_change as c')
    .innerJoin('museum as m', 'm.id', 'c.museum_id')
    .leftJoin('app_user as u', 'u.id', 'c.reporter_id')
    .select([
      'c.id',
      'c.museum_id',
      'm.name as museum_name',
      'c.field',
      'c.old',
      'c.new',
      'c.origin',
      'c.source',
      sql<string | null>`u.handle::text`.as('reporter_handle'),
      'c.note',
      'c.created_at',
      sql<number>`GREATEST(0, floor(extract(epoch FROM now() - c.created_at)))::int`.as('age_s'),
    ])
    .where('c.state', '=', 'pending')
    .orderBy('c.id')
    .limit(o.limit);
  if (o.origin !== undefined) q = q.where('c.origin', '=', o.origin);
  if (o.runId !== undefined) q = q.where('c.run_id', '=', sql<string>`${o.runId}::bigint`);
  if (o.after !== undefined) q = q.where('c.id', '>', o.after);
  return (await q.execute()).map((r) => ({
    id: r.id,
    museum_id: r.museum_id as string,
    museum_name: r.museum_name,
    field: r.field,
    old: asChangeValue(r.old),
    new: asChangeValue(r.new),
    origin: r.origin as AdminChangeItem['origin'],
    source: r.source as AdminChangeItem['source'],
    reporter_handle: r.reporter_handle,
    note: r.note,
    created_at: r.created_at.toISOString(),
    age_s: r.age_s,
  }));
}

export const mountMuseumChanges: AdminMount = (admin, { db }) => {
  admin.get('/museum-changes', async (c) => {
    requireStaff(c);
    const q = parseQuery(c, AdminChangeQuery);
    const after = q.cursor === undefined ? undefined : z.uuid().safeParse(q.cursor);
    if (after !== undefined && !after.success) throw new ApiError('bad_request', ['cursor']);
    const rows = await pendingItems(db, { origin: q.origin, after: after?.data, limit: q.limit + 1 });
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return sendJson(
      c,
      AdminChangeList,
      { items: page, next_cursor: rows.length > q.limit && last !== undefined ? last.id : null },
      CACHE_PRIVATE,
    );
  });

  admin.post('/museum-changes/:id/apply', async (c) => {
    const staff = requireStaff(c);
    const id = parseParam('id', c.req.param('id'), z.uuid());
    const body = await readJson(c, AdminChangeApply);
    if (body.date !== undefined && (body.date > todayAmsterdam() || body.date < DATE_FLOOR))
      throw new ApiError('invalid', ['date']);
    const choice: PresenceChoice =
      body.choice === 'keep'
        ? { keep: true }
        : body.choice === 'hide'
          ? { hide: true }
          : body.choice === 'close' && body.date !== undefined
            ? { close: body.date }
            : {};
    const r = await inTx(db, (trx) => applyChange(trx, actorOf(staff), id, choice));
    return sendJson(c, ChangeDone, { outcome: r.outcome }, CACHE_PRIVATE);
  });

  admin.post('/museum-changes/:id/reject', async (c) => {
    const staff = requireStaff(c);
    const id = parseParam('id', c.req.param('id'), z.uuid());
    await readJson(c, AdminChangeReject);
    const r = await inTx(db, (trx) => rejectChange(trx, actorOf(staff), id));
    return sendJson(c, ChangeDone, { outcome: r.outcome }, CACHE_PRIVATE);
  });
};
