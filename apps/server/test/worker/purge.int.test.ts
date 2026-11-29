import { mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Logger } from '../../src/lib/log.ts';
import { auditPurgeJob, purge } from '../../src/worker/purge.ts';
import { type AuthDb, openAuthDb } from '../auth/fixtures.ts';

let a: AuthDb;
beforeAll(async () => {
  a = await openAuthDb();
});
afterAll(async () => {
  await a.close();
});

const q = (text: string, values: unknown[] = []) => a.admin.query(text, values);
const count = async (table: string) => Number((await q(`SELECT count(*) FROM ${table}`)).rows[0].count);
const ago = (i: string) => `now() - interval '${i}'`;
const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {} };

const mailJob = async (kind: string, state: string, payload: object, age: string) =>
  (
    await q(
      `INSERT INTO job (kind, state, payload, created_at, finished_at)
       VALUES ($1, $2, $3, now() - $4::interval, CASE WHEN $2 IN ('done','failed') THEN now() ELSE NULL END) RETURNING id`,
      [kind, state, JSON.stringify(payload), age],
    )
  ).rows[0].id as string;
const payloadOf = async (id: string) => (await q('SELECT payload FROM job WHERE id = $1', [id])).rows[0].payload;

it('purges every table at its limit, keeps what is inside it, and is idempotent', async () => {
  const u = await a.newUser();
  const sess = (n: string, exp: string, abs: string) =>
    q(
      `INSERT INTO session (id, user_id, host, method, expires_at, absolute_expires_at)
       VALUES (decode(repeat($1, 32), 'hex'), $2, 'public', 'code', ${exp}, ${abs})`,
      [n, u.id],
    );
  await sess('01', ago('2 days'), ago('1 minute')); // both expired
  await sess('02', ago('1 minute'), `now() + interval '1 day'`); // idle expired only
  await sess('03', `now() + interval '1 minute'`, `now() + interval '1 day'`); // live

  const code = (age: string) =>
    q(
      `INSERT INTO email_code (email, purpose, code_hmac, expires_at, created_at)
       VALUES ('x@example.org', 'signin', decode(repeat('ab', 32), 'hex'), now() + interval '1 day', now() - $1::interval)`,
      [age],
    );
  await code('24 hours 1 minute');
  await code('23 hours 59 minutes');

  let h = 0;
  const chal = (exp: string) =>
    q(
      `INSERT INTO auth_challenge (purpose, host, value_hash, expires_at)
       VALUES ('altcha', 'public', decode(lpad($1, 64, '0'), 'hex'), ${exp})`,
      [(++h).toString(16)],
    );
  await chal(ago('61 seconds')); // past the minute of grace (P2b review L4)
  await chal(ago('59 seconds')); // expired, inside the grace: kept
  await chal(`now() + interval '1 minute'`);

  const rl = (key: string, end: string) =>
    q(
      `INSERT INTO rate_limit (bucket, key, window_start, window_end, count)
       VALUES ('b', $1, now() - interval '3 days', ${end}, 1)`,
      [key],
    );
  await rl('old', ago('24 hours 1 minute'));
  await rl('new', ago('23 hours'));

  const job = (state: string, age: string) =>
    q(`INSERT INTO job (kind, state, finished_at) VALUES ('x', $1, now() - $2::interval)`, [state, age]);
  await job('done', '30 days 1 minute');
  await job('failed', '30 days 1 minute');
  await job('done', '29 days');
  await q(`INSERT INTO job (kind, state, created_at) VALUES ('x', 'queued', now() - interval '60 days')`);

  let ih = 0;
  const inv = (exp: string, uses: number, used: string) =>
    q(
      `INSERT INTO invite (code_hmac, max_uses, uses, expires_at, used_at)
       VALUES (decode(lpad($1, 64, '0'), 'hex'), 1, $2, ${exp}, ${used})`,
      [(++ih).toString(16), uses],
    );
  await inv(ago('90 days 1 minute'), 0, 'NULL'); // expired long ago
  await inv(ago('89 days'), 0, 'NULL'); // inside
  await inv(`now() + interval '1 day'`, 1, ago('90 days 1 minute')); // used up long ago
  await inv(`now() + interval '1 day'`, 1, ago('89 days')); // used up recently
  await inv(`now() + interval '1 day'`, 0, ago('91 days')); // not used up: stays

  const ip = (age: string) =>
    q(
      `INSERT INTO content_ip_log (user_id, target_kind, target_id, ip, created_at)
       VALUES (NULL, 'review', uuidv7(), '192.0.2.1', now() - $1::interval)`,
      [age],
    );
  await ip('30 days 1 minute');
  await ip('29 days');

  await q(`INSERT INTO audit_log (at, actor_kind, action) VALUES (now() - interval '5 years', 'system', 'x.y')`);

  const lines: unknown[] = [];
  const logger: Logger = {
    ...quiet,
    info: (f, msg) => {
      expect(msg).toBe('purge_done');
      lines.push(f);
    },
  };
  const counts = await purge(a.worker, logger);
  expect(counts).toMatchObject({
    session: 2,
    email_code: 1,
    auth_challenge: 1,
    rate_limit: 1,
    job: 2,
    invite: 2,
    content_ip_log: 1,
  });
  expect(lines).toEqual([counts]);
  expect(Object.values(counts).every((v) => typeof v === 'number')).toBe(true);

  expect(await count('session')).toBe(1);
  expect(await count('email_code')).toBe(1);
  expect(await count('auth_challenge')).toBe(2);
  expect(await count('rate_limit')).toBe(1);
  expect((await q(`SELECT state FROM job WHERE kind = 'x' ORDER BY state`)).rows.map((r) => r.state)).toEqual([
    'done',
    'queued',
  ]);
  expect(await count('invite')).toBe(3);
  expect(await count('content_ip_log')).toBe(1);
  expect(await count('audit_log')).toBe(1);

  const again = await purge(a.worker, quiet);
  expect(Object.values(again).every((n) => n === 0)).toBe(true);
});

it('nulls sealed values of expired or failed mail jobs, keeps the other keys, never touches a running job', async () => {
  const base = { email_code_id: 'c', locale: 'nl' };
  const old = await mailJob('mail_code', 'queued', { ...base, sealed: 'S' }, '11 minutes');
  const young = await mailJob('mail_code', 'queued', { ...base, sealed: 'S' }, '9 minutes');
  const failedYoung = await mailJob('mail_code', 'failed', { ...base, sealed: 'S' }, '1 minute');
  const running = await mailJob('mail_code', 'running', { ...base, sealed: 'S' }, '1 hour');
  const inv = await mailJob('mail_invite', 'failed', { sealed_code: 'A', sealed_to: 'B', invite_id: 'i' }, '1 minute');
  const note = await mailJob('mail_notice', 'failed', { sealed_to: 'B', user_id: 'u', locale: 'en' }, '1 minute');
  const queuedInv = await mailJob(
    'mail_invite',
    'queued',
    { sealed_code: 'A', sealed_to: 'B', invite_id: 'i' },
    '1 hour',
  );
  const runningInv = await mailJob(
    'mail_invite',
    'running',
    { sealed_code: 'A', sealed_to: 'B', invite_id: 'i' },
    '1 hour',
  );

  const counts = await purge(a.worker, quiet);
  expect(counts.sealed_code).toBe(2);
  expect(counts.sealed_failed).toBe(2);
  expect(await payloadOf(old)).toEqual({ ...base, sealed: null });
  expect(await payloadOf(young)).toEqual({ ...base, sealed: 'S' });
  expect(await payloadOf(failedYoung)).toEqual({ ...base, sealed: null });
  expect(await payloadOf(running)).toEqual({ ...base, sealed: 'S' });
  expect(await payloadOf(inv)).toEqual({ sealed_code: null, sealed_to: null, invite_id: 'i' });
  expect(await payloadOf(note)).toEqual({ sealed_to: null, user_id: 'u', locale: 'en' });
  expect(await payloadOf(queuedInv)).toEqual({ sealed_code: 'A', sealed_to: 'B', invite_id: 'i' });
  expect(await payloadOf(runningInv)).toEqual({ sealed_code: 'A', sealed_to: 'B', invite_id: 'i' });

  const again = await purge(a.worker, quiet);
  expect(again.sealed_code).toBe(0);
  expect(again.sealed_failed).toBe(0);
});

it('purges a visit import after 7 days, pending or confirmed, and keeps a younger one', async () => {
  const u = await a.newUser();
  // One pending import per member (a partial unique index), so each pending row has its own member.
  const imp = async (state: 'pending' | 'confirmed', age: string, userId = u.id) =>
    q(
      `INSERT INTO visit_import (user_id, format, state, rows, created_at, confirmed_at)
       VALUES ($1, 'csv', $2, '[]', now() - $3::interval, CASE WHEN $2 = 'confirmed' THEN now() ELSE NULL END)`,
      [userId, state, age],
    );
  await imp('pending', '7 days 1 minute', (await a.newUser()).id);
  await imp('confirmed', '8 days');
  await imp('confirmed', '6 days 23 hours');
  await imp('pending', '6 days 23 hours');

  expect((await purge(a.worker, quiet)).visit_import).toBe(2);
  expect(await count('visit_import')).toBe(2);
  expect((await purge(a.worker, quiet)).visit_import).toBe(0);
});

it('fails a stuck export, deletes rows after 7 days, and removes orphan, failed, expired and old temporary bundles', async () => {
  const exp = async (state: string, created: string, expires: string | null) => {
    const u = await a.newUser();
    return (
      await q(
        `INSERT INTO data_export (user_id, state, created_at, expires_at)
         VALUES ($1, $2, now() - $3::interval, now() + $4::interval) RETURNING id`,
        [u.id, state, created, expires],
      )
    ).rows[0].id as string;
  };
  const stuck = await exp('queued', '61 minutes', null);
  const young = await exp('queued', '59 minutes', null);
  const old = await exp('failed', '7 days 1 minute', null);
  const live = await exp('ready', '1 hour', '23 hours');
  const expired = await exp('ready', '25 hours', '-1 hour');

  const dir = mkdtempSync(join(tmpdir(), 'mjk-exports-'));
  const bundle = (name: string) => {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, 'export.json'), '{}');
  };
  const orphan = '019a0000-0000-7000-8000-0000000000ff';
  for (const id of [stuck, young, old, live, expired, orphan]) bundle(id);
  bundle('.tmp-old');
  bundle('.tmp-new');
  const twoHoursAgo = new Date(Date.now() - 2 * 3600_000);
  utimesSync(join(dir, '.tmp-old'), twoHoursAgo, twoHoursAgo);
  writeFileSync(join(dir, 'README'), 'not ours');

  const counts = await purge(a.worker, quiet, { exportsDir: dir });
  expect(counts).toMatchObject({ data_export_stuck: 1, data_export: 1, export_bundles: 4, export_tmp: 1 });
  const states = await q('SELECT id, state FROM data_export');
  expect(Object.fromEntries(states.rows.map((r) => [r.id, r.state]))).toEqual({
    [stuck]: 'failed',
    [young]: 'queued',
    [live]: 'ready',
    [expired]: 'ready',
  });
  // The stuck one (now failed), the deleted one, the expired one and the orphan go; a queued one may be finishing.
  expect(readdirSync(dir).sort()).toEqual(['.tmp-new', 'README', live, young].sort());

  const again = await purge(a.worker, quiet, { exportsDir: dir });
  expect(again).toMatchObject({ data_export_stuck: 0, data_export: 0, export_bundles: 0, export_tmp: 0 });
});

it('the 10-minute purge lifts expired bans and reports them as bans_lifted', async () => {
  const expired = await a.newUser({ status: 'banned' });
  const running = await a.newUser({ status: 'banned' });
  await q("UPDATE app_user SET banned_until = now() - interval '1 minute' WHERE id = $1", [expired.id]);
  await q("UPDATE app_user SET banned_until = now() + interval '1 day' WHERE id = $1", [running.id]);
  expect((await purge(a.worker, quiet)).bans_lifted).toBe(1);
  const status = async (id: string) => (await q('SELECT status FROM app_user WHERE id = $1', [id])).rows[0].status;
  expect([await status(expired.id), await status(running.id)]).toEqual(['active', 'banned']);
  expect((await purge(a.worker, quiet)).bans_lifted).toBe(0);
});

it('lifts expired bans first, so a later step that throws keeps no ban past its end', async () => {
  const expired = await a.newUser({ status: 'banned' });
  await q("UPDATE app_user SET banned_until = now() - interval '1 minute' WHERE id = $1", [expired.id]);
  // A file where the exports directory should be: the export step throws (ENOTDIR).
  await expect(purge(a.worker, quiet, { exportsDir: import.meta.filename })).rejects.toThrow();
  expect((await q('SELECT status FROM app_user WHERE id = $1', [expired.id])).rows[0].status).toBe('active');
});

it('the audit_purge job deletes audit rows older than three years and logs only the count', async () => {
  await q('DELETE FROM audit_log');
  await q(
    "INSERT INTO audit_log (at, actor_kind, action) VALUES (now() - interval '3 years 2 days', 'system', 'old.row')",
  );
  await q("INSERT INTO audit_log (at, actor_kind, action) VALUES (now() - interval '1 year', 'system', 'young.row')");
  const lines: [unknown, string][] = [];
  const logger: Logger = { ...quiet, info: (f, msg) => lines.push([f, msg]) };
  await auditPurgeJob(a.worker, logger)({}, { signal: new AbortController().signal });
  expect(lines).toEqual([[{ deleted: 1 }, 'audit_purge']]);
  expect((await q('SELECT action FROM audit_log')).rows).toEqual([{ action: 'young.row' }]);
});
