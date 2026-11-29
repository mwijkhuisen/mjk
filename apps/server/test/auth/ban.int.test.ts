import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { banUser } from '../../src/auth/ban.ts';
import { loadSession, startSession } from '../../src/auth/session.ts';
import { type AuthDb, openAuthDb } from './fixtures.ts';

// Criterion 4 (A§9): a ban revokes every session at once, on both hosts, in the caller's transaction. It writes
// no audit row (P3c: the moderation route writes one per request), and a rollback undoes all of it.

let a: AuthDb;
beforeAll(async () => {
  a = await openAuthDb();
}, 120_000);
afterAll(async () => {
  await a?.close();
});

const user = async (id: string) =>
  (await a.admin.query('SELECT status, banned_until, ban_reason FROM app_user WHERE id = $1', [id])).rows[0];
const sessions = async (id: string) =>
  Number((await a.admin.query('SELECT count(*) AS n FROM session WHERE user_id = $1', [id])).rows[0].n);
const audits = async (id: string) =>
  Number((await a.admin.query('SELECT count(*) AS n FROM audit_log WHERE target_id = $1', [id])).rows[0].n);

describe('banUser', () => {
  it('ends every session and sets the status, the end and the reason; no audit row', async () => {
    const u = await a.newUser();
    const bystander = await a.newUser();
    const mk = (host: 'public' | 'admin', userId = u.id) =>
      startSession(a.db, { userId, host, method: 'code', sentToken: null });
    const tokens = [(await mk('public')).token, (await mk('public')).token, (await mk('admin')).token];
    const keep = (await mk('public', bystander.id)).token;
    expect(await loadSession(a.db, tokens[2] as string, 'admin')).not.toBeNull();

    const reason = 'harassment of another member, case 4711';
    const until = new Date(Date.now() + 7 * 86_400_000);
    expect(await a.db.transaction().execute((trx) => banUser(trx, { userId: u.id, until, reason }))).toBe(true);

    expect(await sessions(u.id)).toBe(0);
    expect(await loadSession(a.db, tokens[0] as string, 'public')).toBeNull();
    expect(await loadSession(a.db, tokens[1] as string, 'public')).toBeNull();
    expect(await loadSession(a.db, tokens[2] as string, 'admin')).toBeNull();
    const row = await user(u.id);
    expect(row.status).toBe('banned');
    expect(row.ban_reason).toBe(reason);
    expect(Math.abs(row.banned_until.getTime() - until.getTime())).toBeLessThan(1_000);
    // Someone else's session is untouched.
    expect((await loadSession(a.db, keep, 'public'))?.user.id).toBe(bystander.id);
    expect(await audits(u.id)).toBe(0);
  });

  it('a rolled-back transaction undoes the ban and keeps the sessions', async () => {
    const u = await a.newUser();
    const { token } = await startSession(a.db, { userId: u.id, host: 'public', method: 'code', sentToken: null });
    const rollback = new Error('rollback');
    await expect(
      a.db.transaction().execute(async (trx) => {
        expect(await banUser(trx, { userId: u.id, until: null, reason: 'spam' })).toBe(true);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(await user(u.id)).toEqual({ status: 'active', banned_until: null, ban_reason: null });
    expect(await sessions(u.id)).toBe(1);
    expect((await loadSession(a.db, token, 'public'))?.user.id).toBe(u.id);
  });

  it('a permanent ban; an unknown user is false and writes nothing', async () => {
    const u = await a.newUser();
    expect(await banUser(a.db, { userId: u.id, until: null, reason: 'spam' })).toBe(true);
    expect(await user(u.id)).toEqual({ status: 'banned', banned_until: null, ban_reason: 'spam' });
    const ghost = '00000000-0000-4000-8000-000000000000';
    expect(await banUser(a.db, { userId: ghost, until: null, reason: 'x' })).toBe(false);
    expect(await audits(ghost)).toBe(0);
  });
});
