import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TERMS_VERSION } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createInvite } from '../../src/auth/invite.ts';
import { startSession } from '../../src/auth/session.ts';
import { accountDeleteJob } from '../../src/lifecycle/deletion.ts';
import { accountsApp, altchaPayload, codeFor, type Req } from '../auth/app.ts';
import { type AuthDb, openAuthDb } from '../auth/fixtures.ts';

// P3d criteria 3 and 4 (A§13.5, D10): the deletion routes. A fresh `delete` code to the member's own address, then
// the code and the choice: the account turns `deleted` at once, every session goes, the handle stays reserved.

let a: AuthDb;
let t: ReturnType<typeof accountsApp>;
let dir: string;
beforeAll(async () => {
  a = await openAuthDb();
  t = accountsApp(a);
  dir = await mkdtemp(join(tmpdir(), 'mjk-del-api-'));
}, 120_000);
afterAll(async () => {
  await a?.close();
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
});

let n = 0;
/** A member with a session, and its own /24 so the limiter buckets never meet. */
async function member() {
  n += 1;
  const u = await a.newUser();
  const token = (await startSession(a.db, { userId: u.id, host: 'public', method: 'code', sentToken: null })).token;
  return { ...u, token, peer: `198.18.${n}.7` };
}
type M = Awaited<ReturnType<typeof member>>;
const post = (m: M, path: string, body?: unknown, over: Partial<Req> = {}) =>
  t.req(path, { method: 'POST', peer: m.peer, cookie: m.token, ...(body === undefined ? {} : { body }), ...over });
const status = async (id: string) =>
  (await a.admin.query('SELECT status, deletion_choice FROM app_user WHERE id = $1', [id])).rows[0];
const sessions = async (id: string) =>
  Number((await a.admin.query('SELECT count(*) AS n FROM session WHERE user_id = $1', [id])).rows[0]?.n);

describe('POST /me/deletion/code', () => {
  it('is 401 signed out and 404 on the admin host', async () => {
    const m = await member();
    expect((await t.req('/me/deletion/code', { method: 'POST', peer: m.peer })).status).toBe(401);
    const r = await post(m, '/me/deletion/code', undefined, { host: 'admin.mjk.test' });
    expect(r.status).toBe(404);
  });

  it('mails one delete code to the member own address, private and no-store', async () => {
    const m = await member();
    const r = await post(m, '/me/deletion/code');
    expect(r.status).toBe(202);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(await r.json()).toEqual({ accepted: true });
    const rows = await a.admin.query("SELECT purpose FROM email_code WHERE email = $1 AND purpose = 'delete'", [
      m.email,
    ]);
    expect(rows.rowCount).toBe(1);
    expect(await codeFor(a, t.keys, m.email, 'delete')).toMatch(/^[0-9]{6}$/);
  });
});

describe('POST /me/deletion', () => {
  it('is 401 signed out, 404 on the admin host and 400 on a malformed body', async () => {
    const m = await member();
    expect((await t.req('/me/deletion', { peer: m.peer, body: { code: '123456', choice: 'all' } })).status).toBe(401);
    const admin = await post(m, '/me/deletion', { code: '123456', choice: 'all' }, { host: 'admin.mjk.test' });
    expect(admin.status).toBe(404);
    const bad = [
      {},
      { code: '12345', choice: 'all' },
      { code: '123456', choice: 'some' },
      { code: '123456', choice: 'all', x: 1 },
    ];
    for (const body of bad) expect((await post(m, '/me/deletion', body)).status, JSON.stringify(body)).toBe(400);
    expect((await status(m.id)).status).toBe('active');
  });

  it('a signin code, a wrong code, an expired code and another member code are 422 on code, and change nothing', async () => {
    const m = await member();
    const other = await member();
    await post(m, '/me/deletion/code');
    await post(other, '/me/deletion/code');
    const otherCode = await codeFor(a, t.keys, other.email, 'delete');
    // A sign-in code for the member's own address.
    await t.req('/auth/code', {
      peer: m.peer,
      body: { email: m.email, purpose: 'signin', altcha: await altchaPayload(t.req), locale: 'nl' },
    });
    const signin = await codeFor(a, t.keys, m.email, 'signin');
    const right = await codeFor(a, t.keys, m.email, 'delete');
    for (const code of [signin, otherCode, right === '000000' ? '000001' : '000000']) {
      const r = await post(m, '/me/deletion', { code, choice: 'all' });
      expect(r.status).toBe(422);
      expect(await r.json()).toEqual({ error: 'invalid', fields: ['code'] });
    }
    await a.admin.query("UPDATE email_code SET expires_at = now() - interval '1 second' WHERE email = $1", [m.email]);
    expect((await post(m, '/me/deletion', { code: right, choice: 'all' })).status).toBe(422);
    expect(await status(m.id)).toEqual({ status: 'active', deletion_choice: null });
    expect(await sessions(m.id)).toBe(1);
  });

  it('the right code deletes at once: every session gone, the cookie cleared, the job queued, the handle reserved', async () => {
    const m = await member();
    const second = (await startSession(a.db, { userId: m.id, host: 'public', method: 'code', sentToken: null })).token;
    await post(m, '/me/deletion/code');
    const code = await codeFor(a, t.keys, m.email, 'delete');
    const r = await post(m, '/me/deletion', { code, choice: 'keep' });
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ accepted: true });
    expect(r.headers.get('set-cookie')).toMatch(/^__Host-mjk_sid=;.*Max-Age=0/);
    expect(await status(m.id)).toEqual({ status: 'deleted', deletion_choice: 'keep' });
    expect(await sessions(m.id)).toBe(0);
    for (const cookie of [m.token, second]) {
      expect((await t.req('/me/deletion/code', { method: 'POST', peer: m.peer, cookie })).status).toBe(401);
    }
    const queued = await a.admin.query("SELECT 1 FROM job WHERE kind = 'account_delete' AND payload->>'user_id' = $1", [
      m.id,
    ]);
    expect(queued.rowCount).toBe(1);

    const done = await accountDeleteJob({
      db: a.worker,
      env: {},
      keys: t.keys,
      quarantineDir: dir,
      originalsDir: dir,
      exportsDir: dir,
    })({ user_id: m.id }, { signal: new AbortController().signal });
    expect(done).toBe('consumed');
    expect((await a.admin.query('SELECT 1 FROM app_user WHERE id = $1', [m.id])).rowCount).toBe(0);

    const who = await member();
    const signup = await t.req('/auth/signup', {
      peer: who.peer,
      body: {
        invite: (await createInvite(a.db, t.keys, { maxUses: 1, days: 14 })).code,
        email: `again.${m.handle}@example.org`,
        handle: m.handle,
        display_name: 'Nieuw lid',
        age_confirmed: true,
        terms_version: TERMS_VERSION,
        altcha: await altchaPayload(t.req),
        locale: 'nl',
      },
    });
    expect(signup.status).toBe(409);
    expect(await signup.json()).toEqual({ error: 'conflict', fields: ['handle'] });
  });
});
