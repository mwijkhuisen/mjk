import {
  AdminMuseumCreate,
  AdminMuseumDetail,
  AdminMuseumList,
  AdminMuseumListQuery,
  AdminMuseumPatch,
  PINNABLE,
  SLUG_MAX,
  SLUG_RE,
} from '@mjk/contracts';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { parseInstantMs } from '../../admin/dates.ts';
import type { Db } from '../../db/kysely.ts';
import type { DB } from '../../db/types.ts';
import {
  AdminError,
  addMuseum,
  type Curated,
  type CurationActor,
  curateMuseum,
  EDITABLE,
  EXIT_NOT_FOUND,
  pinFields,
} from '../../museums/curation.ts';
import { type AdminMount, requireAdmin, type StaffSession } from '../admin.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { parseParam, parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';

// Museums for admins (P3c PR 3; A§7.5, A§14): the curated fields, the pins and a museum added by hand. Every write
// calls the function the CLI calls (museums/curation.ts), on one transaction, with the signed-in admin as the actor:
// one `audit_log` row per call, written there, and a refusal throws, which rolls the transaction back.

/** The domain refusals that are a state conflict (409); every other one is a value the data refuses (422). */
const CONFLICT = new Set([
  'already_taken',
  'slug_taken',
  'not_pending',
  'not_queued',
  'qid_conflict',
  'rce_conflict',
  'list_exists',
  'list_in_future',
  'list_not_newest',
  'list_empty',
  'hide_not_processed_yet',
  'self',
  'stale',
]);

/** A curation refusal as the route's fixed error: `not_found` 404, a state `conflict` 409, else `invalid` 422. The
 * refusal's own code (fixed, never a value) is the one entry of `fields`. */
export function refusal(err: AdminError): ApiError {
  if (err.exit === EXIT_NOT_FOUND) return new ApiError('not_found');
  return new ApiError(CONFLICT.has(err.code) ? 'conflict' : 'invalid', [err.code]);
}

/** One transaction; a refusal of the curation code leaves it (nothing is kept, no audit row) and becomes an ApiError. */
export async function inTx<T>(db: Db, work: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
  try {
    return await db.transaction().execute(work);
  } catch (err) {
    throw err instanceof AdminError ? refusal(err) : err;
  }
}

export const actorOf = (staff: StaffSession): CurationActor => ({ id: staff.user.id, kind: staff.user.role });

/** The earliest date a staff input takes, as the member route's: `0000-01-01` passes the ISO check, and PostgreSQL
 * would refuse it with a 500 and log the value. Compared as text (ISO dates sort as strings), before SQL. */
export const DATE_FLOOR = '1800-01-01';
const FLOOR_MS = Date.UTC(1800, 0, 1);

const DATES: ReadonlySet<string> = new Set(['mk_since', 'mk_until', 'closed_on', 'temp_closed_until']);
const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
const PINNABLE_SET: readonly string[] = PINNABLE;

async function detailOf(db: Db, id: string): Promise<AdminMuseumDetail | undefined> {
  const m = await db
    .selectFrom('museum as m')
    .select([
      'm.id',
      'm.slug',
      'm.name',
      'm.place',
      'm.wikidata_qid',
      'm.museumkaart_status',
      'm.hidden',
      'm.rce_id',
      'm.municipality_code',
      'm.website',
      'm.lat',
      'm.lon',
      'm.categories',
      'm.mk_since',
      'm.mk_until',
      'm.mk_last_verified_at',
      'm.admission_adult_cents',
      'm.price_verified_at',
      'm.photo_policy',
      'm.closed_on',
      'm.temp_closed',
      'm.temp_closed_until',
      'm.pinned_fields',
      sql<number>`(SELECT count(*)::int FROM review r WHERE r.museum_id = m.id AND r.state = 'visible')`.as(
        'review_count',
      ),
      sql<number>`(SELECT count(*)::int FROM museum_change c WHERE c.museum_id = m.id AND c.state = 'pending')`.as(
        'pending_changes',
      ),
    ])
    .where('m.id', '=', id)
    .executeTakeFirst();
  if (m === undefined) return undefined;
  return {
    ...m,
    museumkaart_status: m.museumkaart_status as AdminMuseumDetail['museumkaart_status'],
    photo_policy: m.photo_policy as AdminMuseumDetail['photo_policy'],
    categories: m.categories as AdminMuseumDetail['categories'],
    mk_last_verified_at: iso(m.mk_last_verified_at),
    price_verified_at: iso(m.price_verified_at),
    // The column's CHECK also allows `wikidata_qid`; nothing pins it (only `match resolve` sets it).
    pinned_fields: m.pinned_fields.filter((f) => PINNABLE_SET.includes(f)) as AdminMuseumDetail['pinned_fields'],
  };
}

export const mountMuseums: AdminMount = (admin, { db }) => {
  admin.get('/museums', async (c) => {
    requireAdmin(c);
    const q = parseQuery(c, AdminMuseumListQuery);
    // The keyset is the slug (a lower-case slug is a valid cursor); a cursor of any other shape is refused before SQL.
    if (q.cursor !== undefined && (q.cursor.length > SLUG_MAX || !SLUG_RE.test(q.cursor))) {
      throw new ApiError('bad_request', ['cursor']);
    }
    let query = db
      .selectFrom('museum')
      .select(['id', 'slug', 'name', 'place', 'wikidata_qid', 'museumkaart_status', 'hidden'])
      .orderBy('slug')
      .limit(q.limit + 1);
    if (q.cursor !== undefined) query = query.where('slug', '>', q.cursor);
    if (q.q !== undefined) {
      // A substring of the name or the slug, or an exact QID: strpos, so no LIKE pattern to escape.
      const term = q.q;
      query = query.where(
        sql<boolean>`(strpos(lower(name), lower(${term})) > 0 OR strpos(slug, lower(${term})) > 0 OR wikidata_qid = ${term})`,
      );
    }
    const rows = await query.execute();
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return sendJson(
      c,
      AdminMuseumList,
      {
        items: page.map((r) => ({
          ...r,
          museumkaart_status: r.museumkaart_status as AdminMuseumDetail['museumkaart_status'],
        })),
        next_cursor: rows.length > q.limit && last !== undefined ? last.slug : null,
      },
      CACHE_PRIVATE,
    );
  });

  admin.get('/museums/:id', async (c) => {
    requireAdmin(c);
    const id = parseParam('id', c.req.param('id'), z.uuid());
    const detail = await detailOf(db, id);
    if (detail === undefined) throw new ApiError('not_found');
    return sendJson(c, AdminMuseumDetail, detail, CACHE_PRIVATE);
  });

  admin.post('/museums', async (c) => {
    const staff = requireAdmin(c);
    const input = await readJson(c, AdminMuseumCreate);
    const { id } = await inTx(db, (trx) => addMuseum(trx, actorOf(staff), input));
    const detail = await detailOf(db, id);
    if (detail === undefined) throw new Error('museum_missing');
    return sendJson(c, AdminMuseumDetail, detail, CACHE_PRIVATE, 201);
  });

  admin.patch('/museums/:id', async (c) => {
    const staff = requireAdmin(c);
    const id = parseParam('id', c.req.param('id'), z.uuid());
    const { pinned_fields: pins, ...columns } = await readJson(c, AdminMuseumPatch);
    // The contract's timestamps are ISO strings; the curation code works in milliseconds, as the CSV import does.
    const patch: Record<string, unknown> = {};
    for (const f of EDITABLE) {
      const v = columns[f];
      if (v === undefined) continue;
      if (f === 'mk_last_verified_at' || f === 'price_verified_at') {
        const ms = v === null ? null : parseInstantMs(v as string);
        if (ms === undefined || (ms !== null && ms < FLOOR_MS)) throw new ApiError('invalid', [f]);
        patch[f] = ms;
      } else {
        if (DATES.has(f) && typeof v === 'string' && v < DATE_FLOOR) throw new ApiError('invalid', [f]);
        patch[f] = v;
      }
    }
    const actor = actorOf(staff);
    await inTx(db, async (trx) => {
      if (Object.keys(patch).length > 0) await curateMuseum(trx, actor, id, patch as Partial<Curated>);
      if (pins?.add !== undefined && pins.add.length > 0) await pinFields(trx, actor, id, pins.add, false);
      if (pins?.remove !== undefined && pins.remove.length > 0) await pinFields(trx, actor, id, pins.remove, true);
    });
    const detail = await detailOf(db, id);
    if (detail === undefined) throw new ApiError('not_found');
    return sendJson(c, AdminMuseumDetail, detail, CACHE_PRIVATE);
  });
};
