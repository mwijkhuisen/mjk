import { randomUUID } from 'node:crypto';
import { AdminUserDetail, AdminUserList } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeAuthz } from './authz-table.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c WP2.4: GET /users?q=, GET /users/:id and PATCH /users/:id (A§14, owner Q2): the exact lookup, the address for
// admins only, a role change for admins only (and never one's own), trust for staff (and never one's own) through
// setTrust, one audit row per change and none for a refusal.

let api: AdminApi;
let mod: Staff;
let admin: Staff;
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
  mod = await api.staff('moderator');
  admin = await api.staff('admin');
}, 180_000);
afterAll(() => api?.close());

const ID = randomUUID();
describeAuthz(
  () => api,
  [
    { name: 'user lookup', method: 'GET', path: '/api/admin/users?q=nobody_here', staff: 200, adminOnly: false },
    { name: 'user detail', method: 'GET', path: `/api/admin/users/${ID}`, staff: 404, adminOnly: false },
    {
      name: 'trust change',
      method: 'PATCH',
      path: `/api/admin/users/${ID}`,
      body: { trusted: true },
      staff: 404,
      adminOnly: false,
    },
    {
      name: 'role change',
      method: 'PATCH',
      path: `/api/admin/users/${ID}`,
      body: { role: 'moderator' },
      staff: 404,
      adminOnly: true,
    },
  ],
);

const audits = (target: string) =>
  api.rows<{ actor_id: string; actor_kind: string; action: string; target_kind: string; detail: unknown }>(
    `SELECT actor_id, actor_kind, action, target_kind, detail FROM audit_log
      WHERE target_id = $1 AND action LIKE 'user.%' ORDER BY id`,
    [target],
  );
const totalAudit = () => api.count('SELECT count(*) AS n FROM audit_log');
const member = (handle: string) => api.p.newMember({ handle });

describe('GET /users?q=', () => {
  it('finds one member by exact handle or exact address (an address in any case); anything else is an empty list', async () => {
    const u = await member('zoek_lid_een');
    for (const q of ['zoek_lid_een', u.email, u.email.toUpperCase()]) {
      const r = await mod.call('GET', '/api/admin/users', undefined, { query: `q=${encodeURIComponent(q)}` });
      expect(r.status, q).toBe(200);
      expect(AdminUserList.parse(r.body).items).toEqual([
        { id: u.id, handle: 'zoek_lid_een', display_name: expect.any(String), role: 'user', status: 'active' },
      ]);
    }
    for (const q of ['zoek_lid', 'zoek_lid_eenx', `x${u.email}`]) {
      const r = await mod.call('GET', '/api/admin/users', undefined, { query: `q=${encodeURIComponent(q)}` });
      expect(AdminUserList.parse(r.body).items, q).toEqual([]);
    }
  });

  it('a query that is neither a handle nor an address, a missing one and an unknown parameter are 400', async () => {
    for (const query of ['q=a%20b', 'q=', '', 'q=abc&x=1', 'q=abc&q=def', 'q=a%00b']) {
      const r = await mod.call('GET', '/api/admin/users', undefined, { query });
      expect(r.status, query).toBe(400);
    }
  });
});

describe('GET /users/:id', () => {
  it('shows the counts, the member’s actions and the address to an admin only', async () => {
    const m = await api.review();
    const photo = api.photo;
    await photo(m.userId, m.museumId, m.reviewId, 'approved');
    await photo(m.userId, m.museumId, m.reviewId, 'approved');
    await photo(m.userId, m.museumId, m.reviewId, 'pending_review');
    await photo(m.userId, m.museumId, m.reviewId, 'rejected');
    const banned = await mod.call('POST', '/api/admin/actions', {
      target_kind: 'profile',
      target_id: m.userId,
      type: 'restrict',
      ground_kind: 'terms',
      ground_ref: 'spam',
      facts: 'Reclame.',
    });
    expect(banned.status).toBe(201);

    const asAdmin = await admin.call('GET', `/api/admin/users/${m.userId}`);
    expect(asAdmin.status).toBe(200);
    const d = AdminUserDetail.parse(asAdmin.body);
    expect(d).toMatchObject({
      id: m.userId,
      handle: m.handle,
      role: 'user',
      status: 'active',
      approved_photos: 2,
      pending_photos: 1,
      reviews: 1,
      trusted_at: null,
      trust_hold_at: null,
    });
    expect(d.profile_restricted_at).not.toBeNull();
    expect(d.email).toMatch(/@/);
    expect(d.actions.map((a) => a.type)).toEqual(['restrict']);

    const asMod = AdminUserDetail.parse((await mod.call('GET', `/api/admin/users/${m.userId}`)).body);
    expect(asMod.email).toBeNull();
    expect(JSON.stringify(asMod)).not.toContain(d.email as string);
  });

  it('an unknown id is 404 and a bad one 400', async () => {
    expect((await mod.call('GET', `/api/admin/users/${randomUUID()}`)).status).toBe(404);
    expect((await mod.call('GET', '/api/admin/users/not-a-uuid')).status).toBe(400);
  });
});

describe('PATCH /users/:id: role', () => {
  it('an admin changes a role: 200 with the detail and one audit row of the role', async () => {
    const u = await member('rol_lid_een');
    const before = await totalAudit();
    const r = await admin.call('PATCH', `/api/admin/users/${u.id}`, { role: 'moderator' });
    expect(r.status).toBe(200);
    expect(AdminUserDetail.parse(r.body).role).toBe('moderator');
    expect(await totalAudit()).toBe(before + 1);
    expect(await audits(u.id)).toEqual([
      {
        actor_id: admin.id,
        actor_kind: 'admin',
        action: 'user.role',
        target_kind: 'user',
        detail: { role: 'moderator' },
      },
    ]);
    expect((await api.rows<{ role: string }>('SELECT role FROM app_user WHERE id = $1', [u.id]))[0]?.role).toBe(
      'moderator',
    );
  });

  it('a moderator changing a role is 403, whoever the target, and changes and logs nothing', async () => {
    const u = await member('rol_lid_twee');
    const before = await totalAudit();
    for (const target of [u.id, mod.id, randomUUID()]) {
      const r = await mod.call('PATCH', `/api/admin/users/${target}`, { role: 'admin' });
      expect(r.status, target).toBe(403);
    }
    expect((await api.rows<{ role: string }>('SELECT role FROM app_user WHERE id = $1', [u.id]))[0]?.role).toBe('user');
    expect((await api.rows<{ role: string }>('SELECT role FROM app_user WHERE id = $1', [mod.id]))[0]?.role).toBe(
      'moderator',
    );
    expect(await totalAudit()).toBe(before);
  });

  it('one’s own role is 409 (an admin cannot demote or promote themselves) and logs nothing', async () => {
    const before = await totalAudit();
    expect((await admin.call('PATCH', `/api/admin/users/${admin.id}`, { role: 'user' })).status).toBe(409);
    expect((await admin.call('PATCH', `/api/admin/users/${admin.id}`, { role: 'admin' })).status).toBe(409);
    expect((await api.rows<{ role: string }>('SELECT role FROM app_user WHERE id = $1', [admin.id]))[0]?.role).toBe(
      'admin',
    );
    expect(await totalAudit()).toBe(before);
  });

  it('an unknown or deleted member is 404 and logs nothing', async () => {
    const gone = await member('rol_lid_weg');
    await api.p.owner.query(
      "UPDATE app_user SET status = 'deleted', deletion_choice = 'all', deleted_at = now() WHERE id = $1",
      [gone.id],
    );
    const before = await totalAudit();
    expect((await admin.call('PATCH', `/api/admin/users/${randomUUID()}`, { role: 'moderator' })).status).toBe(404);
    expect((await admin.call('PATCH', `/api/admin/users/${gone.id}`, { role: 'moderator' })).status).toBe(404);
    expect(await totalAudit()).toBe(before);
  });

  it('a body with both fields, neither, an unknown role or an unknown field is 400', async () => {
    const u = await member('rol_lid_drie');
    const before = await totalAudit();
    for (const body of [{ role: 'admin', trusted: true }, {}, { role: 'owner' }, { trusted: 'yes' }, { x: 1 }]) {
      expect((await admin.call('PATCH', `/api/admin/users/${u.id}`, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await totalAudit()).toBe(before);
  });
});

describe('PATCH /users/:id: trust', () => {
  it('revoking trust sets the hold, setting it clears it, each with one audit row of the moderator', async () => {
    const u = await member('trust_lid_een');
    await api.p.owner.query('UPDATE app_user SET trusted_at = now() WHERE id = $1', [u.id]);
    const state = async () =>
      (
        await api.rows<{ trusted: boolean; held: boolean }>(
          'SELECT trusted_at IS NOT NULL AS trusted, trust_hold_at IS NOT NULL AS held FROM app_user WHERE id = $1',
          [u.id],
        )
      )[0];

    const before = await totalAudit();
    const revoke = await mod.call('PATCH', `/api/admin/users/${u.id}`, { trusted: false });
    expect(revoke.status).toBe(200);
    expect(AdminUserDetail.parse(revoke.body)).toMatchObject({ trusted_at: null });
    expect(AdminUserDetail.parse(revoke.body).trust_hold_at).not.toBeNull();
    expect(await state()).toEqual({ trusted: false, held: true });
    expect(await totalAudit()).toBe(before + 1);

    const set = await mod.call('PATCH', `/api/admin/users/${u.id}`, { trusted: true });
    expect(set.status).toBe(200);
    expect(AdminUserDetail.parse(set.body).trusted_at).not.toBeNull();
    expect(AdminUserDetail.parse(set.body).trust_hold_at).toBeNull();
    expect(await state()).toEqual({ trusted: true, held: false });
    expect(await totalAudit()).toBe(before + 2);

    expect(await audits(u.id)).toEqual([
      { actor_id: mod.id, actor_kind: 'moderator', action: 'user.untrust', target_kind: 'user', detail: {} },
      { actor_id: mod.id, actor_kind: 'moderator', action: 'user.trust', target_kind: 'user', detail: {} },
    ]);
  });

  it('one’s own trust is 409 for a moderator and an admin, and an unknown member is 404; nothing is logged', async () => {
    const before = await totalAudit();
    for (const who of [mod, admin]) {
      expect((await who.call('PATCH', `/api/admin/users/${who.id}`, { trusted: true })).status).toBe(409);
      expect((await who.call('PATCH', `/api/admin/users/${who.id}`, { trusted: false })).status).toBe(409);
    }
    expect((await mod.call('PATCH', `/api/admin/users/${randomUUID()}`, { trusted: true })).status).toBe(404);
    expect(await totalAudit()).toBe(before);
  });

  it('a moderator changing a staff account’s trust is 403 and changes and logs nothing; an admin may', async () => {
    const other = await api.staff('moderator');
    const trusted = async (id: string) =>
      (await api.rows<{ t: boolean }>('SELECT trusted_at IS NOT NULL AS t FROM app_user WHERE id = $1', [id]))[0]?.t;
    const before = await totalAudit();
    for (const target of [other.id, admin.id]) {
      for (const value of [true, false]) {
        const r = await mod.call('PATCH', `/api/admin/users/${target}`, { trusted: value });
        expect(r.status, `${target} ${value}`).toBe(403);
        expect(r.body).toEqual({ error: 'forbidden' });
      }
      expect(await trusted(target)).toBe(false);
    }
    expect(await totalAudit()).toBe(before);

    const set = await admin.call('PATCH', `/api/admin/users/${other.id}`, { trusted: true });
    expect(set.status).toBe(200);
    expect(await trusted(other.id)).toBe(true);
    expect(await audits(other.id)).toEqual([
      { actor_id: admin.id, actor_kind: 'admin', action: 'user.trust', target_kind: 'user', detail: {} },
    ]);
  });

  it('a read writes no audit row', async () => {
    const u = await member('trust_lid_twee');
    const before = await totalAudit();
    await mod.call('GET', '/api/admin/users', undefined, { query: `q=${u.handle}` });
    await mod.call('GET', `/api/admin/users/${u.id}`);
    expect(await totalAudit()).toBe(before);
  });
});
