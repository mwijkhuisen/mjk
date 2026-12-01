import { Me, TERMS_VERSION } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSession } from '../../src/auth/session.ts';
import { accountsApp } from '../auth/app.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';

// P3d WP7 (A§14 "poster"): a member whose terms version is old gets 403 `terms_required` on every route that
// creates or edits public content, and `POST /me/terms` lifts it. The routes are read from the app itself, so a
// new unsafe route fails here until it is classified.

const OLD = '2026-11-27';
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** A§14's poster routes. `POST /me/imports/:id/confirm` is one only when the file has ratings: see `rated` below. */
const POSTER = [
  'POST /reviews',
  'PATCH /reviews/:id',
  'POST /uploads',
  'PATCH /media/:id',
  'POST /museums/:slug/changes',
  'POST /me/imports/:id/confirm',
];
/** Every other unsafe route of the public api: member level, public, or a path that needs no terms (deleting one's own). */
const NOT_POSTER = [
  'POST /auth/code',
  'POST /auth/code/verify',
  'POST /auth/signout',
  'POST /auth/signout-all',
  'POST /auth/password',
  'PUT /me/password',
  'DELETE /me/password',
  'POST /me/visits/bulk',
  'PUT /me/wishlist/:museum_id',
  'POST /auth/signup',
  'POST /auth/passkey/options',
  'POST /auth/passkey/verify',
  'POST /auth/passkey/reauth/options',
  'POST /auth/passkey/reauth/verify',
  'PATCH /me',
  'POST /me/email',
  'POST /me/email/verify',
  // P3d: deleting an account never needs the current terms (A§13.5); it works while posting is paused too.
  'POST /me/deletion/code',
  'POST /me/deletion',
  'POST /me/terms',
  'DELETE /me/sessions/:ref',
  'POST /me/passkeys/options',
  'POST /me/passkeys',
  'PATCH /me/passkeys/:ref',
  'DELETE /me/passkeys/:ref',
  'POST /me/visits',
  'PATCH /me/visits/:id',
  'DELETE /me/visits/:id',
  'DELETE /me/wishlist/:museum_id',
  'POST /me/imports',
  'POST /me/exports',
  'DELETE /reviews/:id',
  'PUT /uploads/:id/chunks/:n',
  'POST /uploads/:id/complete',
  'DELETE /uploads/:id',
  'DELETE /media/:id',
  'POST /reports',
  'POST /appeals',
];

let p: PassportDb;
let t: ReturnType<typeof accountsApp>;
beforeAll(async () => {
  p = await openPassportDb();
  t = accountsApp(p);
}, 180_000);
afterAll(async () => {
  await p?.close();
});

const unsafeRoutes = (): string[] => {
  const seen = new Set<string>();
  for (const r of t.app.routes) {
    if (!UNSAFE.has(r.method) || !r.path.startsWith('/api/v1/')) continue;
    seen.add(`${r.method} ${r.path.slice('/api/v1'.length).replace(/\{[^}]*\}/g, '')}`);
  }
  return [...seen].sort();
};

describe('the poster gate', () => {
  it('every unsafe /api/v1 route is classified, and the poster set is the five of A§14 plus the rated import', () => {
    const known = new Set([...POSTER, ...NOT_POSTER]);
    expect(unsafeRoutes().filter((r) => !known.has(r))).toEqual([]);
    // A classified route that is gone is a stale table, not a pass.
    expect([...known].filter((r) => !unsafeRoutes().includes(r))).toEqual([]);
    expect(POSTER).toHaveLength(6);
  });

  const SLUG = async () => (await p.visible(40)).slug;
  const UUID = '00000000-0000-4000-8000-000000000000';
  const counts = async () =>
    JSON.stringify(
      (
        await p.admin.query(`SELECT (SELECT count(*) FROM review) r, (SELECT count(*) FROM media) m,
         (SELECT count(*) FROM museum_change) c, (SELECT count(*) FROM visit) v,
         (SELECT count(*) FROM visit_import WHERE state = 'pending') i`)
      ).rows[0],
    );

  it.each(POSTER)('%s: old terms 403 terms_required and nothing is created; accepting lifts it', async (route) => {
    const [method, path] = route.split(' ') as [string, string];
    const slug = await SLUG();
    const u = await p.newMember();
    await p.admin.query('UPDATE app_user SET terms_version = $2 WHERE id = $1', [u.id, OLD]);
    const token = (await startSession(p.db, { userId: u.id, host: 'public', method: 'code', sentToken: null })).token;
    const peer = '198.51.100.7';
    let url = path.replace(':slug', slug).replace(':id', UUID);
    let body: unknown = {};
    if (path === '/me/imports/:id/confirm') {
      // The conditional route: a file with a rating publishes a review, so it needs the terms.
      const m = await p.visible(41);
      const up = await t.req('/me/imports', {
        cookie: token,
        peer,
        body: { format: 'csv', content: `museum_id,datum,rating\n${m.id},2026-06-01,4\n` },
      });
      expect(up.status).toBe(201);
      url = `/me/imports/${((await up.json()) as { id: string }).id}/confirm`;
      body = { choose: [], skip: [] };
    }
    const send = () => t.req(url, { method, cookie: token, peer, body });

    const before = await counts();
    const refused = await send();
    expect([refused.status, await refused.json()]).toEqual([403, { error: 'terms_required' }]);
    expect(await counts()).toBe(before);

    const ok = await t.req('/me/terms', { cookie: token, peer, body: { version: TERMS_VERSION } });
    expect(ok.status).toBe(200);
    const after = await send();
    expect(after.status).not.toBe(403);
    expect(after.status).not.toBe(401);
  });

  it.each(POSTER.filter((r) => r !== 'POST /me/imports/:id/confirm'))(
    '%s: a member on the current version never gets terms_required',
    async (route) => {
      const [method, path] = route.split(' ') as [string, string];
      const u = await p.newMember();
      const token = (await startSession(p.db, { userId: u.id, host: 'public', method: 'code', sentToken: null })).token;
      const res = await t.req(path.replace(':slug', await SLUG()).replace(':id', UUID), {
        method,
        cookie: token,
        peer: '198.51.100.8',
        body: {},
      });
      expect(res.status).not.toBe(403);
      expect(await res.text()).not.toContain('terms_required');
    },
  );
});

describe('POST /me/terms', () => {
  const user = async (version = OLD) => {
    const u = await p.newMember();
    await p.admin.query('UPDATE app_user SET terms_version = $2 WHERE id = $1', [u.id, version]);
    const token = (await startSession(p.db, { userId: u.id, host: 'public', method: 'code', sentToken: null })).token;
    return { u, token };
  };
  const versionOf = async (id: string) =>
    (await p.admin.query('SELECT terms_version v, terms_accepted_at a FROM app_user WHERE id = $1', [id])).rows[0];

  it('anonymous is a 401', async () => {
    const r = await t.req('/me/terms', { body: { version: TERMS_VERSION } });
    expect([r.status, await r.json()]).toEqual([401, { error: 'unauthorized' }]);
  });

  it('a stale version is a 409 and changes nothing; so does an unknown key or a missing one', async () => {
    const { u, token } = await user();
    const r = await t.req('/me/terms', { cookie: token, body: { version: OLD } });
    expect([r.status, await r.json()]).toEqual([409, { error: 'conflict' }]);
    expect((await versionOf(u.id)).v).toBe(OLD);
    expect((await t.req('/me/terms', { cookie: token, body: {} })).status).toBe(400);
    expect((await t.req('/me/terms', { cookie: token, body: { version: TERMS_VERSION, extra: 1 } })).status).toBe(400);
  });

  it('the current version is a 200 with terms_current true, stores the server constant, and spares others', async () => {
    const { u, token } = await user();
    const other = await user();
    const before = (await versionOf(u.id)).a as Date;
    const r = await t.req('/me/terms', { cookie: token, body: { version: TERMS_VERSION } });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const me = Me.parse(await r.json());
    expect(me.user?.terms_current).toBe(true);
    const row = await versionOf(u.id);
    expect(row.v).toBe(TERMS_VERSION);
    expect((row.a as Date).getTime()).toBeGreaterThan(before.getTime() - 1);
    expect((await versionOf(other.u.id)).v).toBe(OLD);
    const get = Me.parse(await (await t.req('/me', { cookie: other.token })).json());
    expect(get.user?.terms_current).toBe(false);
  });

  it('works while posting is paused', async () => {
    const { token } = await user();
    await p.admin.query(`UPDATE posting SET state = 'paused'`);
    try {
      const r = await t.req('/me/terms', { cookie: token, body: { version: TERMS_VERSION } });
      expect(r.status).toBe(200);
    } finally {
      await p.admin.query(`UPDATE posting SET state = 'open'`);
    }
  });
});
