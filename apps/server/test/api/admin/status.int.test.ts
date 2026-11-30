import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdminStatus } from '@mjk/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { describeAuthz } from './authz-table.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c K5: GET /api/admin/status. Codes and counts only; the guard files come from a scratch directory.

let api: AdminApi;
let mod: Staff;
let admin: Staff;
let guard: string;
const savedCap = process.env.MJK_MAIL_CAP;
useAccessCerts();
beforeAll(async () => {
  guard = await mkdtemp(join(tmpdir(), 'mjk-status-guard-'));
  api = await openAdminApi({ guardDir: guard });
  mod = await api.staff('moderator');
  admin = await api.staff('admin');
}, 180_000);
afterAll(async () => {
  await api?.close();
  if (guard !== undefined) await rm(guard, { recursive: true, force: true });
});
afterEach(() => {
  if (savedCap === undefined) delete process.env.MJK_MAIL_CAP;
  else process.env.MJK_MAIL_CAP = savedCap;
});

describeAuthz(() => api, [{ name: 'status', method: 'GET', path: '/api/admin/status', staff: 200, adminOnly: false }]);

const status = async (who: Staff) => {
  const res = await who.call('GET', '/api/admin/status');
  expect(res.status).toBe(200);
  return { res, body: AdminStatus.parse(res.body), text: JSON.stringify(res.body) };
};
const at = (agoMs: number) => new Date(Date.now() - agoMs).toISOString().slice(0, 19).concat('Z');
const monthRow = (count: number) =>
  api.rows(
    `INSERT INTO rate_limit (bucket, key, window_start, window_end, count)
     VALUES ('mail_sent', 'site',
       date_trunc('month', now() AT TIME ZONE 'Europe/Amsterdam') AT TIME ZONE 'Europe/Amsterdam',
       (date_trunc('month', now() AT TIME ZONE 'Europe/Amsterdam') + interval '1 month') AT TIME ZONE 'Europe/Amsterdam', $1)
     ON CONFLICT (bucket, key, window_start) DO UPDATE SET count = $1`,
    [count],
  );

describe('GET /api/admin/status', () => {
  it('shows jobs, failed jobs and sync runs as codes and counts, and nothing else', async () => {
    const leak = 'leak.persoon@example.org';
    await api.rows(
      `INSERT INTO job (kind, state, last_error, payload, finished_at)
       VALUES ('media_publish', 'failed', 'store_unavailable', $1::jsonb, now()),
              ('media_publish', 'failed', 'store_unavailable', $1::jsonb, now()),
              ('mail_notice', 'failed', NULL, $1::jsonb, now()),
              ('stats_recompute', 'queued', NULL, '{}', NULL)`,
      [JSON.stringify({ to: leak, path: '/srv/mjk/quarantine/geheim' })],
    );
    const noticeText = 'Uniek-verhaal-van-de-melder-9981';
    await api.notice({ target_id: (await api.review()).reviewId, explanation: noticeText, receivedAgoS: 3600 });
    // Oldest first: the newest id (i = 0) is the refused run.
    for (let i = 6; i >= 0; i--) {
      await api.rows(
        `INSERT INTO museum_sync_run (mode, started_at, finished_at, outcome, code, counts, wikidata_rows)
         VALUES ('sync', now() - make_interval(hours => $1), now(), $2, $3, '{"changed_total": 3}', $4)`,
        [i + 1, i === 0 ? 'refused' : 'applied', i === 0 ? 'mass_change' : null, 1300 + i],
      );
    }
    const { res, body, text } = await status(admin);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(body.failed).toContainEqual({ kind: 'media_publish', last_error: 'store_unavailable', count: 2 });
    expect(body.failed).toContainEqual({ kind: 'mail_notice', last_error: null, count: 1 });
    expect(body.jobs).toContainEqual({ kind: 'media_publish', state: 'failed', count: 2 });
    expect(body.jobs).toContainEqual({ kind: 'stats_recompute', state: 'queued', count: 1 });
    expect(body.sync_runs).toHaveLength(5);
    expect(body.sync_runs[0]).toMatchObject({ outcome: 'refused', code: 'mass_change', wikidata_rows: 1300 });
    expect(body.sync_runs[0]?.counts).toEqual({ changed_total: 3 });
    expect(body.queues.notices).toBeGreaterThanOrEqual(3600);
    // Nothing of the payloads, the notice, a path or an address, and no staff email.
    for (const needle of [leak, 'geheim', noticeText, '/srv/', guard, admin.email, mod.email, admin.handle])
      expect(text).not.toContain(needle);
    expect(text).not.toMatch(/[@\\]/);
  });

  it('reads the guard files: the last backup and drill, and the disk', async () => {
    await writeFile(join(guard, 'backup'), `at=${at(3_600_000)}\nresult=ok\n`);
    await writeFile(join(guard, 'drill'), `at=${at(40 * 86_400_000)}\nresult=failed\n`);
    await writeFile(join(guard, 'disk'), `free_pct=8\nfree_bytes=1\ntotal_bytes=12\nchecked=${at(60_000)}\n`);
    const { body } = await status(mod);
    expect(body.backup).toMatchObject({ known: true, result: 'ok' });
    expect(body.drill).toMatchObject({ known: true, result: 'failed' });
    expect(body.disk).toMatchObject({ known: true, free_pct: 8, under_guard: true });
  });

  it('a missing or malformed guard file is unknown, never an error', async () => {
    await rm(join(guard, 'backup'), { force: true });
    await writeFile(join(guard, 'drill'), '<script>alert(1)</script>\n');
    await writeFile(join(guard, 'disk'), `free_pct=40\nchecked=${at(-3_600_000)}\n`);
    const { body, text } = await status(admin);
    expect(body.backup).toEqual({ known: false });
    expect(body.drill).toEqual({ known: false });
    expect(body.disk).toEqual({ known: false });
    expect(text).not.toContain('script');
  });

  it('the match queue is the admin’s: null for a moderator, an age for an admin', async () => {
    const run = (
      await api.rows<{ id: string }>(
        `INSERT INTO museum_sync_run (mode, outcome) VALUES ('sync', 'applied') RETURNING id`,
      )
    )[0] as { id: string };
    await api.rows(
      `INSERT INTO museum_source_row (source, external_id, payload, hash, fetched_at, run_id, match_state, match_reason)
       VALUES ('wikidata', 'Q-status-1', '{}', repeat('a', 64), now() - interval '2 hours', $1, 'new', 'no_candidate')`,
      [run.id],
    );
    // A row gone from its source is not in the queue (the list and the CLI skip it), so its age does not count.
    await api.rows(
      `INSERT INTO museum_source_row
         (source, external_id, payload, hash, fetched_at, run_id, match_state, match_reason, gone_since_run_id)
       VALUES ('wikidata', 'Q-status-gone', '{}', repeat('b', 64), now() - interval '2 days', $1, 'new', 'no_candidate', $1)`,
      [run.id],
    );
    expect((await status(mod)).body.queues.matches).toBeNull();
    const matches = (await status(admin)).body.queues.matches;
    expect(matches).toBeGreaterThanOrEqual(7200);
    expect(matches).toBeLessThan(86_400);
  });

  it('the month’s mails against MJK_MAIL_CAP', async () => {
    process.env.MJK_MAIL_CAP = '100';
    await monthRow(79);
    expect((await status(admin)).body.mail).toEqual({ count: 79, cap: 100, near: false });
    await monthRow(80);
    expect((await status(admin)).body.mail).toEqual({ count: 80, cap: 100, near: true });
    delete process.env.MJK_MAIL_CAP;
    expect((await status(mod)).body.mail).toEqual({ count: 80, cap: null, near: false });
  });
});
