import { EmptyQuery, MuseumReport, MuseumReportAccepted, SlugParam } from '@mjk/contracts';
import { sql } from 'kysely';
import { BUCKETS, enforce, hit, userKey } from '../../auth/limiter.ts';
import { assertPostingOpen } from '../../posting.ts';
import type { ApiApp, ApiDeps } from '../app.ts';
import { readStrict } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { clientOr429 } from '../middleware/client-address.ts';
import { requirePoster } from '../middleware/session.ts';
import { parseParam, parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';

// "Meld een wijziging" (P3c K4, owner Q7): POST /museums/:slug/changes. A member reports one field of a museum as a
// structured value; the one thing written is a pending `museum_change` (origin `report`, the reporter, the museum's
// current value as `old`, the proposed one as `new`, the optional note), plus the day's bucket hit and one
// `content_ip_log` row, all in one transaction. The museum row itself never changes: a moderator applies the report.
// Mounted on the api role's own app only (mountAccounts), never on ssr's, and a 404 on the admin host (app.ts).
// The paused posting state covers it (Q11). Nothing here logs: the request log holds no body, value or note.

type Row = {
  museumkaart_status: string;
  admission_adult_cents: number | null;
  photo_policy: string;
  website: string | null;
  closed_on: string | null;
  temp_closed: boolean;
};

/** The museum's current value of each reportable field: a report's `old`. */
const CURRENT = {
  museumkaart_status: (m) => m.museumkaart_status,
  admission_adult_cents: (m) => m.admission_adult_cents,
  photo_policy: (m) => m.photo_policy,
  website: (m) => m.website,
  closed_on: (m) => m.closed_on,
  temp_closed: (m) => m.temp_closed,
} as const satisfies Record<MuseumReport['field'], (m: Row) => unknown>;

export function mountMuseumReports(v1: ApiApp, deps: ApiDeps): void {
  const { db, logger, keys } = deps;
  if (keys === undefined) throw new Error('museum_reports_need_keys');

  v1.post('/museums/:slug/changes', async (c) => {
    const userId = requirePoster(c).user.id;
    const slug = parseParam('slug', c.req.param('slug'), SlugParam);
    parseQuery(c, EmptyQuery);
    const body = await readStrict(c, MuseumReport);
    // Not after today by the database's date (the closed-on rule everywhere else reads Europe/Amsterdam).
    // Compared as text in JavaScript (ISO dates sort as strings): the member's value never reaches a SQL cast, whose
    // failure PostgreSQL would log with the value (a year 0000 passes the contract's ISO check; CLAUDE.md).
    if (body.field === 'closed_on') {
      const { rows } = await sql<{ today: string }>`
        SELECT (now() AT TIME ZONE 'Europe/Amsterdam')::date::text AS today`.execute(db);
      const today = rows[0]?.today;
      if (today === undefined || body.value > today || body.value < '1800-01-01')
        throw new ApiError('invalid', ['value']);
    }
    await assertPostingOpen(db);
    const client = clientOr429(c, logger, BUCKETS.museumReportUserDay);
    await db.transaction().execute(async (trx) => {
      const museum = await trx
        .selectFrom('museum')
        .select([
          'id',
          'museumkaart_status',
          'admission_adult_cents',
          'photo_policy',
          'website',
          'closed_on',
          'temp_closed',
        ])
        .where('slug', '=', slug)
        .where('hidden', '=', false)
        .executeTakeFirst();
      if (museum === undefined) throw new ApiError('not_found');
      // One pending report per museum and field (the unique index): a second one is a 409, nothing else written.
      const row = await trx
        .insertInto('museum_change')
        .values({
          museum_id: museum.id,
          field: body.field,
          old: JSON.stringify(CURRENT[body.field](museum)),
          new: JSON.stringify(body.value),
          origin: 'report',
          state: 'pending',
          reporter_id: userId,
          note: body.note ?? null,
        })
        .onConflict((oc) => oc.columns(['museum_id', 'field', 'source']).where('state', '=', 'pending').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (row === undefined) throw new ApiError('conflict');
      enforce(
        logger,
        BUCKETS.museumReportUserDay,
        await hit(trx, BUCKETS.museumReportUserDay, userKey(keys, 'museum_report', userId)),
      );
      await trx
        .insertInto('content_ip_log')
        .values({ user_id: userId, target_kind: 'museum_change', target_id: row.id, ip: client.address })
        .execute();
    });
    return sendJson(c, MuseumReportAccepted, {}, CACHE_PRIVATE, 202);
  });
}
