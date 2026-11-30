import { type AdminSyncRun, AdminSyncRunDetail, AdminSyncRunList, RunId } from '@mjk/contracts';
import { sql } from 'kysely';
import type { Db } from '../../db/kysely.ts';
import { type AdminMount, requireAdmin } from '../admin.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { parseParam } from '../query.ts';
import { sendJson } from '../respond.ts';
import { pendingItems } from './museum-changes.ts';

// The museum sync's runs for admins (P3c PR 3; A§7.4, A§14): GET /api/admin/sync-runs, the newest 50, and
// GET /api/admin/sync-runs/:id with the changes that run left pending (at most 200, oldest first). Reads only: a run
// is the worker's row, and the audit log has nothing to say about one. The run id is a bigint, a decimal string here.

const RUNS = 50;
const CHANGES = 200;

async function runs(db: Db, where?: string): Promise<AdminSyncRun[]> {
  let q = db
    .selectFrom('museum_sync_run')
    .select([
      sql<string>`id::text`.as('id'),
      'mode',
      'started_at',
      'finished_at',
      'wikidata_rows',
      'rce_rows',
      'outcome',
      'code',
      'accept_drop',
      'accept_changes',
      'counts',
    ])
    .orderBy('id', 'desc')
    .limit(RUNS);
  if (where !== undefined) q = q.where('id', '=', sql<string>`${where}::bigint`);
  return (await q.execute()).map((r) => ({
    id: r.id,
    mode: r.mode as AdminSyncRun['mode'],
    started_at: r.started_at.toISOString(),
    finished_at: r.finished_at?.toISOString() ?? null,
    wikidata_rows: r.wikidata_rows,
    rce_rows: r.rce_rows,
    outcome: r.outcome as AdminSyncRun['outcome'],
    code: r.code,
    accept_drop: r.accept_drop as AdminSyncRun['accept_drop'],
    accept_changes: r.accept_changes,
    counts: r.counts as AdminSyncRun['counts'],
  }));
}

export const mountSyncRuns: AdminMount = (admin, { db }) => {
  admin.get('/sync-runs', async (c) => {
    requireAdmin(c);
    return sendJson(c, AdminSyncRunList, { items: await runs(db) }, CACHE_PRIVATE);
  });

  admin.get('/sync-runs/:id', async (c) => {
    requireAdmin(c);
    // RunId holds the id to a bigint's range, so the cast cannot fail.
    const id = parseParam('id', c.req.param('id'), RunId);
    const run = (await runs(db, id))[0];
    if (run === undefined) throw new ApiError('not_found');
    const changes = await pendingItems(db, { runId: id, limit: CHANGES });
    return sendJson(c, AdminSyncRunDetail, { ...run, changes }, CACHE_PRIVATE);
  });
};
