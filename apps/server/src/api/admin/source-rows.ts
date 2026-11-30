import { AdminMatchList, AdminMatchQuery, AdminMatchResolve, Slug } from '@mjk/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { parseSourceRef, type ResolveAction, resolveMatch } from '../../museums/review.ts';
import { type AdminMount, requireAdmin } from '../admin.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';
import { actorOf, inTx } from './museums.ts';

// The match queue (P3c PR 3; A§7.4, plan §2.4, A§14): the source rows no rule could place (`new`, `ambiguous`; a
// row the source dropped is not queued), and their resolution through the CLI's `resolveMatch` (link to a museum,
// make a new one, ignore). Rows are keyed by (source, external_id), so the cursor is that pair as base64url text,
// decoded and checked against the key's own shape before SQL. One `source_row.match` audit row per resolution.

/** The answer of a resolution: what it did, and the museum's slug when it linked or created one. */
const MatchDone = z.strictObject({
  outcome: z.enum(['linked', 'created', 'ignored']),
  slug: Slug.nullable(),
});

const encodeCursor = (source: string, externalId: string): string =>
  Buffer.from(`${source}:${externalId}`, 'utf8').toString('base64url');

export const mountSourceRows: AdminMount = (admin, { db }) => {
  admin.get('/source-rows', async (c) => {
    requireAdmin(c);
    const q = parseQuery(c, AdminMatchQuery);
    let after: { source: string; externalId: string } | undefined;
    if (q.cursor !== undefined) {
      after = parseSourceRef(Buffer.from(q.cursor, 'base64url').toString('utf8'));
      if (after === undefined) throw new ApiError('bad_request', ['cursor']);
    }
    let query = db
      .selectFrom('museum_source_row')
      .select([
        'source',
        'external_id',
        'match_reason',
        'candidate_ids',
        'fetched_at',
        sql<string | null>`payload->>'name'`.as('name'),
        sql<string | null>`payload->>'place'`.as('place'),
      ])
      .where('match_state', 'in', ['new', 'ambiguous'])
      .where('gone_since_run_id', 'is', null)
      .orderBy('source')
      .orderBy('external_id')
      .limit(q.limit + 1);
    if (after !== undefined) {
      query = query.where(sql<boolean>`(source, external_id) > (${after.source}::text, ${after.externalId}::text)`);
    }
    const rows = await query.execute();
    const page = rows.slice(0, q.limit);
    const ids = [...new Set(page.flatMap((r) => r.candidate_ids))];
    const known = new Map(
      ids.length === 0
        ? []
        : (await db.selectFrom('museum').select(['id', 'slug', 'name', 'place']).where('id', 'in', ids).execute()).map(
            (m) => [m.id, m] as const,
          ),
    );
    const last = page.at(-1);
    return sendJson(
      c,
      AdminMatchList,
      {
        items: page.map((r) => ({
          source: r.source as 'wikidata' | 'rce',
          external_id: r.external_id,
          reason: r.match_reason as 'no_candidate' | 'ambiguous' | 'qid_conflict' | 'qid_link' | 'duplicate' | null,
          name: r.name,
          place: r.place,
          fetched_at: r.fetched_at.toISOString(),
          candidates: r.candidate_ids.flatMap((id) => known.get(id) ?? []).slice(0, 20),
        })),
        next_cursor: rows.length > q.limit && last !== undefined ? encodeCursor(last.source, last.external_id) : null,
      },
      CACHE_PRIVATE,
    );
  });

  admin.post('/source-rows/:source/:external_id/match', async (c) => {
    const staff = requireAdmin(c);
    // The key's own shapes (a QID, an RCE id) are checked before it reaches a query.
    const ref = parseSourceRef(`${c.req.param('source')}:${c.req.param('external_id')}`);
    if (ref === undefined) throw new ApiError('bad_request', ['external_id']);
    const body = await readJson(c, AdminMatchResolve);
    const action: ResolveAction =
      body.action === 'museum'
        ? { kind: 'museum', museum: body.museum, replaceQid: body.replace_qid === true }
        : { kind: body.action };
    const r = await inTx(db, (trx) => resolveMatch(trx, actorOf(staff), ref, action));
    return sendJson(c, MatchDone, r, CACHE_PRIVATE);
  });
};
