import { describe, expect, it } from 'vitest';
import { startSession } from '../../../src/auth/session.ts';
import { type AdminApi, accessJwt, PUBLIC_HOST } from './harness.ts';

// P3c WP2.4: the authorization table of authz.int.test.ts, for a file's own routes. Every route against every
// kind of caller: no Access JWT, another email's JWT, the public host, no session, a member's and a public-host
// session, a banned moderator, a moderator and an admin. `adminOnly` routes are 403 for a moderator.

export type AuthzRoute = {
  name: string;
  method: string;
  path: string;
  body?: unknown;
  /** What a signed-in staff member gets (for a target that does not exist, or a request that changes nothing). */
  staff: number;
  adminOnly: boolean;
};

export function describeAuthz(getApi: () => AdminApi, routes: readonly AuthzRoute[]): void {
  describe.each(routes)('authorization: $name ($method $path)', (r) => {
    const api = getApi;
    const call = (o: Parameters<AdminApi['request']>[2]) => api().request(r.method, r.path, { body: r.body, ...o });
    const sessionOf = async (userId: string, host: 'admin' | 'public') =>
      (await startSession(api().p.db, { userId, host, method: 'code', sentToken: null })).token;

    it('no Access JWT → 401', async () => {
      const admin = await api().staff('admin');
      expect((await call({ cookie: await sessionOf(admin.id, 'admin') })).status).toBe(401);
      expect((await call({})).status).toBe(401);
    });

    it('a JWT for another email → 403', async () => {
      const admin = await api().staff('admin');
      const cookie = await sessionOf(admin.id, 'admin');
      expect((await call({ jwt: await accessJwt('someone.else@example.org'), cookie })).status).toBe(403);
    });

    it('the public host → 404, even with a valid JWT and session', async () => {
      const admin = await api().staff('admin');
      const cookie = await sessionOf(admin.id, 'admin');
      expect((await call({ host: PUBLIC_HOST, jwt: await accessJwt(admin.email), cookie })).status).toBe(404);
      expect((await call({ host: PUBLIC_HOST })).status).toBe(404);
    });

    it('a JWT and no session → 401', async () => {
      const admin = await api().staff('admin');
      expect((await call({ jwt: await accessJwt(admin.email) })).status).toBe(401);
    });

    it('a member’s admin-host session → 403', async () => {
      const member = await api().staff('user');
      expect((await member.call(r.method, r.path, r.body)).status).toBe(403);
    });

    it('a public-host session → 401', async () => {
      const admin = await api().staff('admin');
      const cookie = await sessionOf(admin.id, 'public');
      expect((await call({ jwt: await accessJwt(admin.email), cookie })).status).toBe(401);
    });

    it('a banned moderator → 401', async () => {
      const banned = await api().staff('moderator', { status: 'banned' });
      expect((await banned.call(r.method, r.path, r.body)).status).toBe(401);
    });

    it(`a moderator → ${r.adminOnly ? '403' : 'the route'}`, async () => {
      const mod = await api().staff('moderator');
      const res = await mod.call(r.method, r.path, r.body);
      expect(res.status).toBe(r.adminOnly ? 403 : r.staff);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
    });

    it('an admin → the route', async () => {
      const admin = await api().staff('admin');
      const res = await admin.call(r.method, r.path, r.body);
      expect(res.status).toBe(r.staff);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
    });
  });
}
