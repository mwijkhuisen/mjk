import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSession } from '../../../src/auth/session.ts';
import { type AdminApi, accessJwt, openAdminApi, PUBLIC_HOST, useAccessCerts } from './harness.ts';

// P3c WP1.6: who may call each moderation route (D22, A§14). Every route against every kind of caller: no Access
// JWT, another email's JWT, the public host, no session, a member's and a public-host session, a banned
// moderator, a moderator and an admin. The appeal routes are the admin's alone. A refused call leaves no audit row.

let api: AdminApi;
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
}, 180_000);
afterAll(() => api?.close());

const ID = randomUUID();
const NO_ACTION = { decision: 'no_action' };
const REMOVE = {
  target_kind: 'review',
  target_id: ID,
  type: 'remove',
  ground_kind: 'terms',
  ground_ref: 'spam',
  facts: 'x',
};

/** Each route, a body that passes its contract, and what a signed-in staff member gets for a target that does not exist. */
const ROUTES: Array<{ name: string; method: string; path: string; body?: unknown; staff: number; adminOnly: boolean }> =
  [
    { name: 'list notices', method: 'GET', path: '/api/admin/notices', staff: 200, adminOnly: false },
    { name: 'notice detail', method: 'GET', path: `/api/admin/notices/${ID}`, staff: 404, adminOnly: false },
    {
      name: 'notice decision',
      method: 'POST',
      path: `/api/admin/notices/${ID}/decision`,
      body: NO_ACTION,
      staff: 404,
      adminOnly: false,
    },
    { name: 'take action', method: 'POST', path: '/api/admin/actions', body: REMOVE, staff: 404, adminOnly: false },
    {
      name: 'list actions',
      method: 'GET',
      path: `/api/admin/actions?target=review:${ID}`,
      staff: 200,
      adminOnly: false,
    },
    { name: 'list appeals', method: 'GET', path: '/api/admin/appeals', staff: 200, adminOnly: true },
    {
      name: 'appeal decision',
      method: 'POST',
      path: `/api/admin/appeals/${ID}/decision`,
      body: { decision: 'appeal_denied' },
      staff: 404,
      adminOnly: true,
    },
    // P3c PR 2: the queue, the preview and the approval.
    { name: 'queue summary', method: 'GET', path: '/api/admin/queue', staff: 200, adminOnly: false },
    { name: 'photo queue', method: 'GET', path: '/api/admin/queue/photos', staff: 200, adminOnly: false },
    { name: 'photo preview', method: 'GET', path: `/api/admin/media/${ID}/preview`, staff: 404, adminOnly: false },
    { name: 'photo approve', method: 'POST', path: `/api/admin/media/${ID}/approve`, staff: 404, adminOnly: false },
  ];

describe.each(ROUTES)('$name ($method $path)', (r) => {
  const call = (o: Parameters<AdminApi['request']>[2]) => api.request(r.method, r.path, { body: r.body, ...o });

  it('no Access JWT → 401', async () => {
    const admin = await api.staff('admin');
    // The cookie alone is not enough: the Access JWT comes first.
    const cookie = (await startSession(api.p.db, { userId: admin.id, host: 'admin', method: 'code', sentToken: null }))
      .token;
    expect((await call({ cookie })).status).toBe(401);
    expect((await call({})).status).toBe(401);
  });

  it('a JWT for another email → 403', async () => {
    const admin = await api.staff('admin');
    const cookie = (await startSession(api.p.db, { userId: admin.id, host: 'admin', method: 'code', sentToken: null }))
      .token;
    expect((await call({ jwt: await accessJwt('someone.else@example.org'), cookie })).status).toBe(403);
  });

  it('the public host → 404, even with a valid JWT and session', async () => {
    const admin = await api.staff('admin');
    const cookie = (await startSession(api.p.db, { userId: admin.id, host: 'admin', method: 'code', sentToken: null }))
      .token;
    expect((await call({ host: PUBLIC_HOST, jwt: await accessJwt(admin.email), cookie })).status).toBe(404);
    expect((await call({ host: PUBLIC_HOST })).status).toBe(404);
  });

  it('a JWT and no session → 401', async () => {
    const admin = await api.staff('admin');
    expect((await call({ jwt: await accessJwt(admin.email) })).status).toBe(401);
  });

  it('a member’s admin-host session → 403', async () => {
    const member = await api.staff('user');
    expect((await member.call(r.method, r.path, r.body)).status).toBe(403);
  });

  it('a public-host session → 401', async () => {
    const admin = await api.staff('admin');
    const cookie = (await startSession(api.p.db, { userId: admin.id, host: 'public', method: 'code', sentToken: null }))
      .token;
    expect((await call({ jwt: await accessJwt(admin.email), cookie })).status).toBe(401);
  });

  it('a banned moderator → refused (no session survives a ban)', async () => {
    const banned = await api.staff('moderator', { status: 'banned' });
    const status = (await banned.call(r.method, r.path, r.body)).status;
    expect(status).toBe(401);
  });

  it(`a moderator → ${r.adminOnly ? '403' : 'the route'}`, async () => {
    const mod = await api.staff('moderator');
    const res = await mod.call(r.method, r.path, r.body);
    expect(res.status).toBe(r.adminOnly ? 403 : r.staff);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('an admin → the route', async () => {
    const admin = await api.staff('admin');
    const res = await admin.call(r.method, r.path, r.body);
    expect(res.status).toBe(r.staff);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});

it('no refused call wrote an audit row', async () => {
  expect(
    await api.count(`SELECT count(*) AS n FROM audit_log WHERE action LIKE 'moderation.%' OR action LIKE '%.decide'`),
  ).toBe(0);
});
