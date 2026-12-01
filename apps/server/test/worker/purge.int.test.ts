import { mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pgInterval, RETENTION } from '@mjk/contracts';
import { sql } from 'kysely';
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

// A§13.2: every row whose mechanism is `purge` or `function` has a case (a new row without one fails). The value
// names the test that covers it.
const CASES: Record<string, string> = {
  sessions: 'purges every table at its limit',
  email_codes: 'purges every table at its limit',
  rate_limit: 'purges every table at its limit',
  content_ip_log: 'purges every table at its limit',
  jobs: 'purges every table at its limit',
  invite: 'purges every table at its limit',
  audit_log: 'the audit_purge job deletes audit rows', // and 'no login can delete from audit_log directly'
  visit_import: 'purges a visit import after 7 days',
  data_export: 'fails a stuck export',
  notices_actions: 'notices and moderation actions go after 3 years',
  museum_change_reporter: 'museum_change reporter and note are nulled',
  reserved_handles: 'a handle reservation goes at its own end',
  uploads: 'media/purge.int.test.ts: purges an upload left unfinished',
  unattached_photos: 'media/purge.int.test.ts: unattached',
};

it('every purge or function row of A§13.2 has a case', async () => {
  const { readFileSync } = await import('node:fs');
  const ids = Object.entries(RETENTION)
    .filter(([, r]) => r.mechanism === 'purge' || r.mechanism === 'function')
    .map(([id]) => id);
  expect(Object.keys(CASES).sort()).toEqual(ids.sort());
  const here = readFileSync(import.meta.filename, 'utf8');
  const media = readFileSync(join(import.meta.dirname, '../media/purge.int.test.ts'), 'utf8');
  for (const t of Object.values(CASES)) {
    const [file, name] = t.startsWith('media/') ? [media, t.slice(t.indexOf(': ') + 2)] : [here, t];
    expect(file).toContain(name);
  }
});

it('no login can delete from audit_log directly; only audit_log_purge() removes rows', async () => {
  for (const db of [a.worker, a.db]) {
    await expect(sql`DELETE FROM audit_log`.execute(db)).rejects.toThrow(/permission denied/);
  }
});

it('notices and moderation actions go after 3 years, their removed text with them; a younger one stays', async () => {
  const notice = async (age: string) =>
    (
      await q(
        `INSERT INTO notice (target_kind, target_id, category, explanation, good_faith, notifier_name, notifier_email, locale, received_at)
         VALUES ('review', uuidv7(), 'other_illegal', 'x', true, 'N', 'n@example.org', 'nl', now() - $1::interval) RETURNING id`,
        [age],
      )
    ).rows[0].id as string;
  const action = async (age: string, noticeId: string | null) =>
    q(
      `INSERT INTO moderation_action (target_kind, target_id, type, ground_kind, ground_ref, facts, removed_text, notice_id, created_at)
       VALUES ('review', uuidv7(), 'remove', 'law', 'x', 'f', 'text', $2, now() - $1::interval)`,
      [age, noticeId],
    );
  await q('DELETE FROM moderation_action');
  await q('DELETE FROM notice');
  const oldN = await notice('3 years 1 day');
  const newN = await notice('2 years 364 days');
  await action('3 years 1 day', oldN);
  await action('2 years 364 days', newN);
  const counts = await purge(a.worker, quiet);
  expect(counts).toMatchObject({ notice: 1, moderation_action: 1 });
  expect((await q('SELECT id FROM notice')).rows).toEqual([{ id: newN }]);
  expect(await count('moderation_action')).toBe(1);
  expect((await q('SELECT removed_text FROM moderation_action')).rows).toEqual([{ removed_text: 'text' }]);
});

it('keeps an old action while its sanction is in force: a ban of a member still banned, a restriction still on', async () => {
  await q('DELETE FROM moderation_action');
  const sanction = async (kind: 'user' | 'profile', type: string, userId: string, age: string) =>
    (
      await q(
        `INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type, ground_kind, ground_ref, facts, created_at)
         VALUES ($1, $2, $2, $3, CASE WHEN $3 IN ('ban', 'restrict') THEN 'terms' END,
                 CASE WHEN $3 IN ('ban', 'restrict') THEN 'spam' END, CASE WHEN $3 IN ('ban', 'restrict') THEN 'f' END,
                 now() - $4::interval) RETURNING id`,
        [kind, userId, type, age],
      )
    ).rows[0].id as string;
  const old = '3 years 1 day';
  // In force: a permanent ban of a member who is still banned, a restriction of a profile still restricted.
  const banned = await a.newUser({ status: 'banned' });
  const restricted = await a.newUser();
  await q('UPDATE app_user SET profile_restricted_at = now() WHERE id = $1', [restricted.id]);
  const banKept = await sanction('user', 'ban', banned.id, old);
  const restrictKept = await sanction('profile', 'restrict', restricted.id, old);
  // Lifted: the ban of a member who is active again, the restriction of a profile restored since.
  const lifted = await a.newUser();
  await sanction('user', 'ban', lifted.id, old);
  await sanction('user', 'unban', lifted.id, '3 years 12 hours');
  await sanction('profile', 'restrict', lifted.id, old);
  // A member banned again later: the earlier ban is not the one in force.
  await sanction('user', 'ban', banned.id, '4 years');
  const counts = await purge(a.worker, quiet);
  expect(counts.moderation_action).toBe(4);
  expect((await q('SELECT id FROM moderation_action ORDER BY id')).rows.map((r) => r.id).sort()).toEqual(
    [banKept, restrictKept].sort(),
  );
  // Once the sanction ends, the next run deletes the record past its 3 years.
  await q(`UPDATE app_user SET status = 'active' WHERE id = $1`, [banned.id]);
  await q('UPDATE app_user SET profile_restricted_at = NULL WHERE id = $1', [restricted.id]);
  expect((await purge(a.worker, quiet)).moderation_action).toBe(2);
  expect(await count('moderation_action')).toBe(0);
});

it('every SQL interval of the database purges equals RETENTION (code review M2)', async () => {
  const literals = async (fn: string) =>
    [
      ...((await q('SELECT pg_get_functiondef($1::regprocedure) AS d', [fn])).rows[0].d as string).matchAll(
        /interval '([^']+)'/g,
      ),
    ].map((m) => m[1]);
  expect(await literals('public.retention_purge_records()')).toEqual([
    pgInterval(RETENTION.notices_actions.period),
    pgInterval(RETENTION.notices_actions.period),
    pgInterval(RETENTION.museum_change_reporter.period),
  ]);
  expect(await literals('public.audit_log_purge()')).toEqual([pgInterval(RETENTION.audit_log.period)]);
  expect(await literals('public.delete_account(uuid)')).toEqual([pgInterval(RETENTION.reserved_handles.period)]);
});

it('museum_change reporter and note are nulled after 3 years; a younger change keeps both', async () => {
  const u = await a.newUser();
  const change = async (age: string) =>
    (
      await q(
        `INSERT INTO museum_change (field, origin, state, reporter_id, note, created_at)
         VALUES ('name', 'report', 'rejected', $1, 'n', now() - $2::interval) RETURNING id`,
        [u.id, age],
      )
    ).rows[0].id as string;
  const oldC = await change('3 years 1 day');
  const newC = await change('2 years 364 days');
  expect((await purge(a.worker, quiet)).museum_change_reporter).toBe(1);
  const row = async (id: string) =>
    (await q('SELECT reporter_id, note FROM museum_change WHERE id = $1', [id])).rows[0];
  expect(await row(oldC)).toEqual({ reporter_id: null, note: null });
  expect(await row(newC)).toEqual({ reporter_id: u.id, note: 'n' });
  expect((await purge(a.worker, quiet)).museum_change_reporter).toBe(0);
});

it('a handle reservation goes at its own end', async () => {
  await q(
    `INSERT INTO handle_reservation (handle, until) VALUES ('gone_handle', now() - interval '1 minute'),
       ('kept_handle', now() + interval '1 minute')`,
  );
  expect((await purge(a.worker, quiet)).handle_reservation).toBe(1);
  expect((await q('SELECT handle FROM handle_reservation')).rows.map((r) => r.handle)).toEqual(['kept_handle']);
});

it('account_delete_requeued queues one job for a deleted account without an open one, and only once', async () => {
  const bare = await a.newUser({ status: 'deleted' });
  const queued = await a.newUser({ status: 'deleted' });
  const active = await a.newUser();
  await q(`INSERT INTO job (kind, payload) VALUES ('account_delete', $1)`, [JSON.stringify({ user_id: queued.id })]);
  const open = async (id: string) =>
    Number(
      (await q(`SELECT count(*) AS n FROM job WHERE kind = 'account_delete' AND payload->>'user_id' = $1`, [id]))
        .rows[0].n,
    );
  const lines: Record<string, number>[] = [];
  const logger: Logger = { ...quiet, info: (f) => lines.push(f as Record<string, number>) };
  const counts = await purge(a.worker, logger);
  expect(counts.account_delete_requeued).toBeGreaterThanOrEqual(1);
  expect([await open(bare.id), await open(queued.id), await open(active.id)]).toEqual([1, 1, 0]);
  expect(Object.values(lines[0] ?? {}).every((v) => typeof v === 'number')).toBe(true);
  for (const k of ['notice', 'moderation_action', 'museum_change_reporter', 'handle_reservation']) {
    expect(counts).toHaveProperty(k);
  }
  expect((await purge(a.worker, quiet)).account_delete_requeued).toBe(0);
  expect(await open(bare.id)).toBe(1);
});

it('account_delete_requeued waits an hour after a failed deletion before it queues the next (code review L5)', async () => {
  const recent = await a.newUser({ status: 'deleted' });
  const older = await a.newUser({ status: 'deleted' });
  const failed = (id: string, age: string) =>
    q(
      `INSERT INTO job (kind, state, payload, attempts, finished_at, last_error)
       VALUES ('account_delete', 'failed', $1, 5, now() - $2::interval, 'account_media_left')`,
      [JSON.stringify({ user_id: id }), age],
    );
  await failed(recent.id, '59 minutes');
  await failed(older.id, '61 minutes');
  await purge(a.worker, quiet);
  const queued = async (id: string) =>
    Number(
      (
        await q(
          `SELECT count(*) AS n FROM job WHERE kind = 'account_delete' AND state = 'queued' AND payload->>'user_id' = $1`,
          [id],
        )
      ).rows[0].n,
    );
  expect([await queued(recent.id), await queued(older.id)]).toEqual([0, 1]);
});
