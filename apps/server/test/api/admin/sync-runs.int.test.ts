import { AdminSyncRunDetail, AdminSyncRunList } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeAuthz } from './authz-table.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c PR 3 (K3): GET /sync-runs and GET /sync-runs/:id, for admins. Reads only: no audit row.

let api: AdminApi;
let admin: Staff;
let first: string;
let second: string;
let museumId: string;
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
  admin = await api.staff('admin');
  museumId = (await api.p.visible(3)).id;
  const run = async (sql: string) => ((await api.rows<{ id: string }>(sql))[0] as { id: string }).id;
  first = await run(
    `INSERT INTO museum_sync_run (mode, wikidata_rows, rce_rows, counts, outcome, finished_at)
     VALUES ('seed', 1400, 1300, '{"created": 1400, "pinned": 0, "mode": "seed"}'::jsonb, 'applied', now()) RETURNING id::text AS id`,
  );
  second = await run(
    `INSERT INTO museum_sync_run (mode, outcome, code, accept_drop, accept_changes, finished_at)
     VALUES ('sync', 'refused', 'mass_change', 'rce', true, now()) RETURNING id::text AS id`,
  );
  await api.rows(
    `INSERT INTO museum_change (museum_id, field, old, new, origin, state, run_id)
     VALUES ($1, 'name_en', 'null', '"Naam"', 'sync', 'pending', $2::bigint),
            ($1, 'description_nl', 'null', '"Tekst"', 'sync', 'applied', $2::bigint)`,
    [museumId, second],
  );
}, 180_000);
afterAll(() => api?.close());

describeAuthz(
  () => api,
  [
    { name: 'sync run list', method: 'GET', path: '/api/admin/sync-runs', staff: 200, adminOnly: true },
    { name: 'sync run detail', method: 'GET', path: '/api/admin/sync-runs/987654321', staff: 404, adminOnly: true },
  ],
);

describe('GET /sync-runs', () => {
  it('lists the newest runs first, with their counts', async () => {
    const r = await admin.call('GET', '/api/admin/sync-runs');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const { items } = AdminSyncRunList.parse(r.body);
    expect(items.map((i) => i.id)).toEqual([second, first]);
    expect(items[0]).toMatchObject({
      mode: 'sync',
      outcome: 'refused',
      code: 'mass_change',
      accept_drop: 'rce',
      accept_changes: true,
      wikidata_rows: null,
    });
    expect(items[1]).toMatchObject({ mode: 'seed', wikidata_rows: 1400, rce_rows: 1300 });
    expect(items[1]?.counts).toEqual({ created: 1400, pinned: 0, mode: 'seed' });
  });
});

describe('GET /sync-runs/:id', () => {
  it('has the changes the run left pending, and only those', async () => {
    const d = AdminSyncRunDetail.parse((await admin.call('GET', `/api/admin/sync-runs/${second}`)).body);
    expect(d.id).toBe(second);
    expect(d.changes).toHaveLength(1);
    expect(d.changes[0]).toMatchObject({ field: 'name_en', museum_id: museumId, origin: 'sync', new: 'Naam' });
    expect(AdminSyncRunDetail.parse((await admin.call('GET', `/api/admin/sync-runs/${first}`)).body).changes).toEqual(
      [],
    );
  });

  it('refuses an id that is not a bigint before SQL, and an unknown run is a 404', async () => {
    for (const id of ['abc', '0', '-1', '1.5', '99999999999999999999', "1'", '01']) {
      expect((await admin.call('GET', `/api/admin/sync-runs/${encodeURIComponent(id)}`)).status, id).toBe(400);
    }
    expect((await admin.call('GET', '/api/admin/sync-runs/987654321')).status).toBe(404);
  });

  it('writes no audit row', async () => {
    expect(await api.count('SELECT count(*) AS n FROM audit_log')).toBe(0);
  });
});
