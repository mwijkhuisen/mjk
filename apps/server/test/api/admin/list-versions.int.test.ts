import { AdminListVersion, AdminListVersions } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayAmsterdam } from '../../../src/admin/dates.ts';
import { describeAuthz } from './authz-table.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c PR 3 (K3): GET and POST /list-versions, for admins. Publishing calls the CLI's publishList: the participating,
// visible museums copied into a new version; not in the future, only newer than the newest; `published_by` is the
// admin; one `list.publish` audit row, none for a refusal or a read.

let api: AdminApi;
let admin: Staff;
let mod: Staff;
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
  admin = await api.staff('admin');
  mod = await api.staff('moderator');
}, 180_000);
afterAll(() => api?.close());

describeAuthz(
  () => api,
  [
    { name: 'list versions', method: 'GET', path: '/api/admin/list-versions', staff: 200, adminOnly: true },
    // Older than the seeded list, so the admin's call is a refusal and changes nothing.
    {
      name: 'publish list',
      method: 'POST',
      path: '/api/admin/list-versions',
      body: { published_on: '2001-01-01' },
      staff: 409,
      adminOnly: true,
    },
  ],
);

const versions = async () => AdminListVersions.parse((await admin.call('GET', '/api/admin/list-versions')).body).items;
const audits = () =>
  api.rows<{
    actor_id: string;
    actor_kind: string;
    action: string;
    target_kind: string;
    target_id: string;
    detail: unknown;
  }>(
    "SELECT actor_id, actor_kind, action, target_kind, target_id, detail FROM audit_log WHERE action = 'list.publish' ORDER BY id",
  );
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

describe('GET /list-versions', () => {
  it('has the newest version first with N, its members', async () => {
    const [current] = await versions();
    if (current === undefined) throw new Error('no seeded list');
    expect(current.n).toBeGreaterThan(0);
    expect(current.published_by).toBeNull();
    expect(await api.count('SELECT count(*) AS n FROM mk_list_member WHERE list_version_id = $1', [current.id])).toBe(
      current.n,
    );
  });
});

describe('POST /list-versions', () => {
  it('an empty list is refused whole: the version row is not kept either', async () => {
    const visible = (await api.rows<{ id: string }>('SELECT id FROM museum WHERE NOT hidden')).map((r) => r.id);
    await api.p.owner.query('UPDATE museum SET hidden = true');
    try {
      const count = (await versions()).length;
      const audit = await api.count('SELECT count(*) AS n FROM audit_log');
      const r = await admin.call('POST', '/api/admin/list-versions', {});
      expect([r.status, r.body]).toEqual([409, { error: 'conflict', fields: ['list_empty'] }]);
      expect((await versions()).length).toBe(count);
      expect(await api.count('SELECT count(*) AS n FROM audit_log')).toBe(audit);
    } finally {
      await api.p.owner.query('UPDATE museum SET hidden = false WHERE id = ANY($1::uuid[])', [visible]);
    }
  });

  it('publishes today as a new version with the admin as author, N, and one list.publish row', async () => {
    const before = await versions();
    const expected = await api.count(
      "SELECT count(*) AS n FROM museum WHERE museumkaart_status = 'participating' AND NOT hidden",
    );
    const r = await admin.call('POST', '/api/admin/list-versions', {});
    expect(r.status).toBe(201);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const v = AdminListVersion.parse(r.body);
    expect(v).toMatchObject({ published_on: todayAmsterdam(), n: expected, published_by: admin.handle });
    expect((await versions())[0]?.id).toBe(v.id);
    expect((await versions()).length).toBe(before.length + 1);
    expect(await audits()).toEqual([
      {
        actor_id: admin.id,
        actor_kind: 'admin',
        action: 'list.publish',
        target_kind: 'mk_list_version',
        target_id: v.id,
        detail: { n: expected },
      },
    ]);
  });

  it('refuses a second list for the same day, an older one and a future one, with fixed 409s and no row', async () => {
    const audit = await api.count('SELECT count(*) AS n FROM audit_log');
    const count = (await versions()).length;
    const same = await admin.call('POST', '/api/admin/list-versions', { published_on: todayAmsterdam() });
    expect([same.status, same.body]).toEqual([409, { error: 'conflict', fields: ['list_exists'] }]);
    const old = await admin.call('POST', '/api/admin/list-versions', { published_on: '2001-01-01' });
    expect([old.status, old.body]).toEqual([409, { error: 'conflict', fields: ['list_not_newest'] }]);
    const future = await admin.call('POST', '/api/admin/list-versions', {
      published_on: nextDay(nextDay(todayAmsterdam())),
    });
    expect([future.status, future.body]).toEqual([409, { error: 'conflict', fields: ['list_in_future'] }]);
    expect((await versions()).length).toBe(count);
    expect(await api.count('SELECT count(*) AS n FROM audit_log')).toBe(audit);
  });

  it('refuses a bad body (400), a moderator (403), and reads write nothing', async () => {
    const audit = await api.count('SELECT count(*) AS n FROM audit_log');
    for (const body of [{ published_on: '2026-02-30' }, { published_on: 'today' }, { x: 1 }, undefined]) {
      expect((await admin.call('POST', '/api/admin/list-versions', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await mod.call('POST', '/api/admin/list-versions', {})).status).toBe(403);
    await versions();
    expect(await api.count('SELECT count(*) AS n FROM audit_log')).toBe(audit);
  });
});
