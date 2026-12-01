import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RETENTION } from '@mjk/contracts';
import { http, passthrough } from 'msw';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { server } from '../../../../test/msw.setup.ts';
import { memoryLogger } from '../../src/lib/log.ts';
import {
  ACCOUNT_DELETE_JOB,
  accountDeleteJob,
  type DeletionChoice,
  requestDeletion,
} from '../../src/lifecycle/deletion.ts';
import { memoryMailer } from '../../src/mail/mailer.ts';
import { MAIL_DELETION_OWNER_JOB, MAIL_NOTICE_JOB } from '../../src/mail/payloads.ts';
import { mediaPublishJob } from '../../src/media/publish.ts';
import type { R2Client } from '../../src/media/r2.ts';
import { mailJobs } from '../../src/worker/mail.ts';
import { tablesHolding } from '../auth/fixtures.ts';
import { makeTestKeys } from '../auth/test-keys.ts';
import { dropBucket, listKeys, minioBucket, minioUrl, pendingPhoto } from '../media/pending.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';

// P3d criteria 1 and 2 (A§13.5, D10): the deletion request (requestDeletion, as mjk_api) and the `account_delete`
// job (as mjk_worker, through the SECURITY DEFINER delete_account()). "Delete everything" leaves no row of the
// member but the records kept on purpose; "keep reviews" keeps the visible reviews as "voormalig lid". The photos'
// R2 keys run on the MinIO stand-in (skipped locally without it, a failure under CI). test/lifecycle/walk.int.test.ts
// walks every user-id column; this file checks the job's behaviour.

const keys = makeTestKeys();
const ENV = {
  MJK_BRAND_NAME: ['Test', 'Brand'].join(''),
  MJK_DOMAIN: 'example.test',
  MJK_CONTACT_EMAIL: 'owner@example.test',
  MJK_MAIL_CAP: '300',
};
const signal = new AbortController().signal;

let p: PassportDb;
let quarantine: string;
let originals: string;
let exportsDir: string;

beforeAll(async () => {
  p = await openPassportDb();
  quarantine = await mkdtemp(join(tmpdir(), 'mjk-del-q-'));
  originals = await mkdtemp(join(tmpdir(), 'mjk-del-orig-'));
  exportsDir = await mkdtemp(join(tmpdir(), 'mjk-del-exp-'));
}, 180_000);
afterAll(async () => {
  await p?.close();
  for (const d of [quarantine, originals, exportsDir])
    if (d !== undefined) await rm(d, { recursive: true, force: true });
});

/** Without MinIO: an R2 client that records the keys it is asked to delete (the job deletes every variant key). */
const deleted: string[] = [];
const fakeR2 = {
  delete: async (key: string) => {
    deleted.push(key);
  },
} as unknown as R2Client;
const job = (r2: R2Client = fakeR2) =>
  accountDeleteJob({
    db: p.worker,
    env: {},
    keys,
    quarantineDir: quarantine,
    originalsDir: originals,
    exportsDir,
    r2,
  });
const request = (userId: string, choice: DeletionChoice, o: { system?: boolean; replay?: boolean } = {}) =>
  p.db.transaction().execute((trx) =>
    requestDeletion(trx, {
      userId,
      choice,
      actor: o.system === true ? { kind: 'system' } : { kind: 'user', id: userId },
      ...(o.replay === true ? { replay: true } : {}),
    }),
  );
const one = async <T>(text: string, params: unknown[] = []): Promise<T | undefined> =>
  (await p.owner.query(text, params)).rows[0] as T | undefined;
const count = async (text: string, params: unknown[] = []): Promise<number> =>
  Number((await one<{ n: string }>(text, params))?.n ?? 0);
const jobsOf = (kind: string, userId: string) =>
  count(`SELECT count(*) AS n FROM job WHERE kind = $1 AND payload->>'user_id' = $2`, [kind, userId]);

/**
 * A member with a row of every kind the deletion touches: a pending photo on a review (pendingPhoto), a second,
 * removed review, a revision, a session, a passkey, a wishlist entry, an import, a ready export with its bundle on
 * disk, a sign-in code, an IP log row, a change report with a note, a notice they filed, an action about them and a
 * queued mail that names them.
 */
let rich = 0;
async function richMember() {
  const ph = await pendingPhoto(p, quarantine, { trusted: false });
  const u = await one<{ email: string; handle: string }>('SELECT email, handle FROM app_user WHERE id = $1', [
    ph.userId,
  ]);
  if (u === undefined || ph.reviewId === null) throw new Error('fixture');
  // One museum per member: a museum holds at most one pending change per field.
  rich += 1;
  const museum2 = await p.visible(5 + rich);
  const visit2 = await p.addVisit(ph.userId, museum2.id, { on: '2026-06-01' });
  const removed = (await one<{ id: string }>(
    `INSERT INTO review (user_id, museum_id, visit_id, rating, state) VALUES ($1, $2, $3, 2, 'removed') RETURNING id`,
    [ph.userId, museum2.id, visit2],
  )) as { id: string };
  await p.owner.query(`INSERT INTO review_revision (review_id, rating, body) VALUES ($1, 3, 'Eerder geschreven')`, [
    ph.reviewId,
  ]);
  await p.owner.query(`UPDATE review SET body = 'Mooi museum' WHERE id = $1`, [ph.reviewId]);
  await p.addWishlist(ph.userId, museum2.id);
  await p.owner.query(
    `INSERT INTO session (id, user_id, host, method, expires_at, absolute_expires_at)
     VALUES ($1, $2, 'public', 'code', now() + interval '1 day', now() + interval '2 days')`,
    [randomBytes(32), ph.userId],
  );
  await p.owner.query(
    `INSERT INTO passkey (credential_id, user_id, public_key, backed_up, name, transports)
     VALUES ($1, $2, $3, true, 'Laptop', '{internal}')`,
    [randomBytes(16), ph.userId, randomBytes(64)],
  );
  await p.owner.query(`INSERT INTO visit_import (user_id, format, rows) VALUES ($1, 'csv', '[]')`, [ph.userId]);
  const exp = (await one<{ id: string }>(
    `INSERT INTO data_export (user_id, state, expires_at) VALUES ($1, 'ready', now() + interval '1 day') RETURNING id`,
    [ph.userId],
  )) as { id: string };
  await mkdir(join(exportsDir, exp.id), { recursive: true });
  await writeFile(join(exportsDir, exp.id, 'export.json'), '{}');
  await p.owner.query(
    `INSERT INTO email_code (email, purpose, code_hmac, expires_at) VALUES ($1, 'signin', $2, now() + interval '10 minutes')`,
    [u.email, randomBytes(32)],
  );
  await p.owner.query(
    `INSERT INTO content_ip_log (user_id, target_kind, target_id, ip) VALUES ($1, 'review', $2, '192.0.2.7')`,
    [ph.userId, ph.reviewId],
  );
  const change = (await one<{ id: string }>(
    `INSERT INTO museum_change (museum_id, field, old, new, origin, state, reporter_id, note)
     VALUES ($1, 'website', 'null'::jsonb, '"https://example.org/"'::jsonb, 'report', 'pending', $2, 'Mijn notitie')
     RETURNING id`,
    [museum2.id, ph.userId],
  )) as { id: string };
  const filed = (await one<{ id: string }>(
    `INSERT INTO notice (target_kind, target_id, category, explanation, notifier_name, notifier_email, good_faith, locale)
     VALUES ('review', gen_random_uuid(), 'terms', 'Dit klopt niet', 'Naam', $1, true, 'nl') RETURNING id`,
    [u.email],
  )) as { id: string };
  const action = (await one<{ id: string }>(
    `INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type, ground_kind, ground_ref, facts)
     VALUES ('review', $1, $2, 'remove', 'terms', 'other_terms', 'Feiten') RETURNING id`,
    [removed.id, ph.userId],
  )) as { id: string };
  await p.owner.query(`INSERT INTO job (kind, payload) VALUES ('mail_export', $1)`, [
    JSON.stringify({ user_id: ph.userId, export_id: exp.id, locale: 'nl' }),
  ]);
  return {
    ...ph,
    ...u,
    removedReview: removed.id,
    exportId: exp.id,
    change: change.id,
    filed: filed.id,
    action: action.id,
  };
}

describe('requestDeletion (as mjk_api)', () => {
  it('turns the account deleted with the choice, ends every session, writes one audit row and queues the job', async () => {
    const m = await richMember();
    expect(await request(m.userId, 'keep')).toBe('requested');
    const u = await one<{ status: string; deletion_choice: string; deleted_at: Date | null }>(
      'SELECT status, deletion_choice, deleted_at FROM app_user WHERE id = $1',
      [m.userId],
    );
    expect(u).toMatchObject({ status: 'deleted', deletion_choice: 'keep' });
    expect(u?.deleted_at).not.toBeNull();
    expect(await count('SELECT count(*) AS n FROM session WHERE user_id = $1', [m.userId])).toBe(0);
    expect(
      await one(`SELECT actor_id, actor_kind, detail FROM audit_log WHERE action = 'user.delete' AND target_id = $1`, [
        m.userId,
      ]),
    ).toEqual({ actor_id: m.userId, actor_kind: 'user', detail: { choice: 'keep' } });
    expect(await jobsOf(ACCOUNT_DELETE_JOB, m.userId)).toBe(1);
    // A second request of the member finds no active account.
    expect(await request(m.userId, 'all')).toBe('absent');
    expect(
      (await one<{ deletion_choice: string }>('SELECT deletion_choice FROM app_user WHERE id = $1', [m.userId]))
        ?.deletion_choice,
    ).toBe('keep');
  });

  it('a member cannot delete a banned account; the system can, and re-queues a deleted one with its stored choice', async () => {
    const banned = await p.newMember({ status: 'banned' });
    expect(await request(banned.id, 'all')).toBe('absent');
    expect(await request(banned.id, 'all', { system: true })).toBe('requested');
    expect(await request(banned.id, 'keep', { system: true, replay: true })).toBe('queued');
    expect(
      (await one<{ deletion_choice: string }>('SELECT deletion_choice FROM app_user WHERE id = $1', [banned.id]))
        ?.deletion_choice,
    ).toBe('all');
    const replayed = await one<{ payload: unknown }>(
      `SELECT payload FROM job WHERE kind = $1 AND payload->>'user_id' = $2 AND payload ? 'replay'`,
      [ACCOUNT_DELETE_JOB, banned.id],
    );
    expect(replayed?.payload).toEqual({ user_id: banned.id, replay: true });
    expect(await request('00000000-0000-7000-8000-000000000000', 'all', { system: true })).toBe('absent');
  });
});

describe('delete_account() (the database half)', () => {
  it('refuses an account that is not deleted, as mjk_worker, and changes nothing', async () => {
    const u = await p.newMember();
    await expect(p.pools.worker.query('SELECT public.delete_account($1)', [u.id])).rejects.toMatchObject({
      code: 'P0002',
    });
    expect(await count('SELECT count(*) AS n FROM app_user WHERE id = $1', [u.id])).toBe(1);
  });

  it('refuses while a photo of the member remains (the job deletes them first)', async () => {
    const ph = await pendingPhoto(p, quarantine, { trusted: false });
    await request(ph.userId, 'all');
    await expect(p.pools.worker.query('SELECT public.delete_account($1)', [ph.userId])).rejects.toMatchObject({
      code: 'P0001',
    });
    expect(await count('SELECT count(*) AS n FROM app_user WHERE id = $1', [ph.userId])).toBe(1);
  });

  it('only mjk_worker may run it', async () => {
    const u = await p.newMember();
    for (const pool of [p.pools.api, p.pools.ssr])
      await expect(pool.query('SELECT public.delete_account($1)', [u.id])).rejects.toMatchObject({ code: '42501' });
    const cfg = await one<{ proconfig: string[] }>(
      `SELECT proconfig FROM pg_proc WHERE proname = 'delete_account' AND pronamespace = 'public'::regnamespace`,
    );
    expect(cfg?.proconfig).toEqual(expect.arrayContaining(['search_path=pg_catalog, pg_temp', 'TimeZone=UTC']));
  });
});

describe('the account_delete job', () => {
  it('"delete everything": no row of the member is left but the records kept on purpose', async () => {
    const m = await richMember();
    const other = await richMember();
    await request(m.userId, 'all');
    expect(await job()({ user_id: m.userId }, { signal })).toBe('consumed');

    expect(await count('SELECT count(*) AS n FROM app_user WHERE id = $1', [m.userId])).toBe(0);
    for (const t of ['session', 'passkey', 'visit', 'wishlist', 'visit_import', 'data_export', 'review', 'media'])
      expect(await count(`SELECT count(*) AS n FROM ${t} WHERE user_id = $1`, [m.userId]), t).toBe(0);
    expect(await count('SELECT count(*) AS n FROM review WHERE id IN ($1, $2)', [m.reviewId, m.removedReview])).toBe(0);
    expect(await count('SELECT count(*) AS n FROM email_code WHERE email = $1', [m.email])).toBe(0);
    // The files: the quarantine copies and the export bundle (the original and R2 run on MinIO below). Every variant
    // key of the photo went to R2's DELETE, though it was never approved and no publish job names it (review L3).
    expect(deleted).toEqual(expect.arrayContaining(m.keys));
    expect(existsSync(join(quarantine, m.id))).toBe(false);
    expect(existsSync(join(exportsDir, m.exportId))).toBe(false);
    // Kept on purpose (A§13.5): the member's link nulled, the record itself kept; a change report loses its note too.
    expect(await one('SELECT user_id FROM content_ip_log WHERE target_id = $1', [m.reviewId])).toEqual({
      user_id: null,
    });
    expect(await one('SELECT reporter_id, note FROM museum_change WHERE id = $1', [m.change])).toEqual({
      reporter_id: null,
      note: null,
    });
    expect(await one('SELECT affected_user_id FROM moderation_action WHERE id = $1', [m.action])).toEqual({
      affected_user_id: null,
    });
    expect(await count('SELECT count(*) AS n FROM notice WHERE id = $1', [m.filed])).toBe(1);
    // The handle stays reserved for RETENTION.reserved_handles (6 months).
    const res = await one<{ months: number }>(
      `SELECT round(extract(epoch FROM until - now()) / 86400 / 30.4)::int AS months FROM handle_reservation WHERE handle = $1`,
      [m.handle],
    );
    expect(res?.months).toBe(RETENTION.reserved_handles.period.n);
    // The jobs: the queued mail that named the member went; the confirmation, the owner's line and the recompute came.
    expect(
      await count(`SELECT count(*) AS n FROM job WHERE kind = 'mail_export' AND payload->>'user_id' = $1`, [m.userId]),
    ).toBe(0);
    expect(await jobsOf(MAIL_NOTICE_JOB, m.userId)).toBe(1);
    expect(await jobsOf(MAIL_DELETION_OWNER_JOB, m.userId)).toBe(1);
    expect(await count(`SELECT count(*) AS n FROM job WHERE kind = 'stats_recompute' AND state = 'queued'`)).toBe(1);
    expect(
      await one(`SELECT actor_kind, detail FROM audit_log WHERE action = 'user.erased' AND target_id = $1`, [m.userId]),
    ).toEqual({ actor_kind: 'system', detail: { choice: 'all' } });
    // The other member is untouched.
    expect(await count('SELECT count(*) AS n FROM review WHERE user_id = $1', [other.userId])).toBe(2);
    expect(existsSync(join(quarantine, other.id))).toBe(true);
    expect(existsSync(join(exportsDir, other.exportId))).toBe(true);

    // Once the mails went, the address is nowhere and the id only in the records kept on purpose.
    const mem = memoryMailer();
    const mails = mailJobs({ db: p.worker, keys, mailer: mem.mailer, logger: memoryLogger().logger, env: ENV });
    for (const kind of [MAIL_NOTICE_JOB, MAIL_DELETION_OWNER_JOB]) {
      const row = await one<{ id: string; payload: unknown }>(
        `SELECT id, payload FROM job WHERE kind = $1 AND payload->>'user_id' = $2`,
        [kind, m.userId],
      );
      expect(await mails[kind]?.(row?.payload, { signal })).toBe('consumed');
      await p.owner.query('DELETE FROM job WHERE id = $1', [row?.id]);
    }
    // The handlers ran outside the queue here; the worker deletes a job that resolves 'consumed', its own included.
    await p.owner.query(`DELETE FROM job WHERE kind = $1 AND payload->>'user_id' = $2`, [ACCOUNT_DELETE_JOB, m.userId]);
    const sent = mem.sent();
    expect(sent.map((s) => s.to).sort()).toEqual([m.email, ENV.MJK_CONTACT_EMAIL].sort());
    const owner = sent.find((s) => s.to === ENV.MJK_CONTACT_EMAIL);
    expect(owner?.text).toMatch(new RegExp(`^${m.userId} deleted \\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z \\(all\\)\\n`));
    expect(owner?.text).not.toContain(m.email);
    expect(owner?.text).not.toContain(m.handle);
    // The notice the member filed keeps its address (kept on purpose); the audit rows keep the id (ids only).
    expect(await tablesHolding(p, m.email)).toEqual(['notice']);
    expect(await tablesHolding(p, m.userId)).toEqual(['audit_log']);
    expect(await tablesHolding(p, m.handle)).toEqual(['handle_reservation']);
  });

  it('"keep reviews": the visible review stays as "voormalig lid" with its visit date, without photos or revisions', async () => {
    const m = await richMember();
    await request(m.userId, 'keep');
    await job()({ user_id: m.userId }, { signal });

    const r = await one<Record<string, unknown>>(
      'SELECT user_id, visit_id, former_member, former_visited_on::text, rating, body, state FROM review WHERE id = $1',
      [m.reviewId],
    );
    expect(r).toEqual({
      user_id: null,
      visit_id: null,
      former_member: true,
      former_visited_on: '2026-05-01',
      rating: 4,
      body: 'Mooi museum',
      state: 'visible',
    });
    // The removed review, the revisions, the photo, the visits and the account went.
    expect(await count('SELECT count(*) AS n FROM review WHERE id = $1', [m.removedReview])).toBe(0);
    expect(await count('SELECT count(*) AS n FROM review_revision WHERE review_id = $1', [m.reviewId])).toBe(0);
    expect(await count('SELECT count(*) AS n FROM media WHERE id = $1', [m.id])).toBe(0);
    expect(await count('SELECT count(*) AS n FROM visit WHERE user_id = $1', [m.userId])).toBe(0);
    expect(await count('SELECT count(*) AS n FROM app_user WHERE id = $1', [m.userId])).toBe(0);
    // Public, as mjk_ssr: "voormalig lid", no handle, no display name, the visit's date.
    const pub = await p.pools.ssr.query('SELECT * FROM pub_review($1)', [m.reviewId]);
    expect(pub.rows[0]).toMatchObject({
      former_member: true,
      author_handle: null,
      author_display_name: null,
      author_active: false,
      visited_on: '2026-05-01',
    });
    expect(JSON.stringify(pub.rows[0])).not.toContain(m.handle);
    // Nobody can edit it: no session path reaches a review without a user (every edit matches user_id).
    expect(await count('SELECT count(*) AS n FROM review WHERE id = $1 AND user_id IS NOT NULL', [m.reviewId])).toBe(0);
    expect(
      await one(`SELECT detail FROM audit_log WHERE action = 'user.erased' AND target_id = $1`, [m.userId]),
    ).toEqual({ detail: { choice: 'keep' } });
  });

  it('is idempotent and a replay sends no mail', async () => {
    const m = await richMember();
    await request(m.userId, 'all', { system: true, replay: true });
    expect(await job()({ user_id: m.userId, replay: true }, { signal })).toBe('consumed');
    expect(await jobsOf(MAIL_NOTICE_JOB, m.userId)).toBe(0);
    expect(await jobsOf(MAIL_DELETION_OWNER_JOB, m.userId)).toBe(0);
    // Again: the account is gone, nothing to do.
    expect(await job()({ user_id: m.userId }, { signal })).toBe('consumed');
    // An active account is never touched by the job.
    const active = await p.newMember();
    expect(await job()({ user_id: active.id }, { signal })).toBe('consumed');
    expect(await count('SELECT count(*) AS n FROM app_user WHERE id = $1', [active.id])).toBe(1);
  });

  it('keeps the announcement whose cursor is the member and its own running row; an earlier failed deletion goes', async () => {
    const m = await p.newMember();
    await request(m.id, 'all');
    // The queue took the job (the handler runs outside it here), an earlier attempt failed, the cursor names them.
    await p.owner.query(
      `UPDATE job SET state = 'running', locked_at = now(), locked_by = 'w' WHERE kind = $1 AND payload->>'user_id' = $2`,
      [ACCOUNT_DELETE_JOB, m.id],
    );
    await p.owner.query(
      `INSERT INTO job (kind, state, payload, finished_at, last_error) VALUES ($1, 'failed', $2, now(), 'account_media_left')`,
      [ACCOUNT_DELETE_JOB, JSON.stringify({ user_id: m.id })],
    );
    await p.owner.query(`INSERT INTO job (kind, payload) VALUES ('terms_announce', $1)`, [
      JSON.stringify({ after: m.id }),
    ]);
    expect(await job()({ user_id: m.id }, { signal })).toBe('consumed');
    const left = await p.owner.query<{ kind: string; state: string }>(
      `SELECT kind, state FROM job WHERE strpos(payload::text, $1) > 0 AND kind IN ($2, 'terms_announce') ORDER BY kind`,
      [m.id, ACCOUNT_DELETE_JOB],
    );
    expect(left.rows).toEqual([
      { kind: ACCOUNT_DELETE_JOB, state: 'running' },
      { kind: 'terms_announce', state: 'queued' },
    ]);
    await p.owner.query(`DELETE FROM job WHERE strpos(payload::text, $1) > 0`, [m.id]);
  });

  it('refuses a payload that is not exactly {user_id[, replay]}', async () => {
    await expect(job()({ user_id: 'x' }, { signal })).rejects.toMatchObject({
      code: 'account_payload_invalid',
      retry: false,
    });
    await expect(job()({ user_id: randomUUIDv7(), replay: false }, { signal })).rejects.toMatchObject({
      code: 'account_payload_invalid',
    });
  });

  it("the owner's line waits for the next month over the cap instead of being dropped", async () => {
    const id = randomUUIDv7();
    await p.owner.query(`INSERT INTO job (kind, payload) VALUES ($1, $2)`, [
      MAIL_DELETION_OWNER_JOB,
      JSON.stringify({ user_id: id, choice: 'keep', at: new Date().toISOString() }),
    ]);
    // A cap of 1 leaves the 70 % tier no room at all (floor(0.7) = 0), so the line must wait.
    const mem = memoryMailer();
    const mails = mailJobs({
      db: p.worker,
      keys,
      mailer: mem.mailer,
      logger: memoryLogger().logger,
      env: { ...ENV, MJK_MAIL_CAP: '1' },
    });
    const row = await one<{ id: string; payload: unknown }>(
      `SELECT id, payload FROM job WHERE kind = $1 AND payload->>'user_id' = $2`,
      [MAIL_DELETION_OWNER_JOB, id],
    );
    expect(await mails[MAIL_DELETION_OWNER_JOB]?.(row?.payload, { signal })).toBe('consumed');
    expect(mem.sent()).toEqual([]);
    expect(
      await count(`SELECT count(*) AS n FROM job WHERE kind = $1 AND payload->>'user_id' = $2 AND run_at > now()`, [
        MAIL_DELETION_OWNER_JOB,
        id,
      ]),
    ).toBe(1);
  });
});

if (minioUrl === '') {
  if (process.env.CI) {
    it('MJK_TEST_MINIO_URL is set in CI', () => {
      expect.fail('MJK_TEST_MINIO_URL must name the MinIO stand-in in CI');
    });
  } else {
    it.skip('account deletion on the MinIO stand-in (skipped: MJK_TEST_MINIO_URL is not set)', () => {});
  }
} else {
  describe('account deletion on the MinIO stand-in', () => {
    const origin = new URL(minioUrl).origin;
    const real = () => server.use(http.all(`${origin}/*`, () => passthrough()));
    let c: R2Client;
    beforeAll(async () => {
      real();
      c = await minioBucket('mjk-acct');
    });
    beforeEach(real);
    afterAll(async () => {
      real();
      if (c !== undefined) await dropBucket(c);
    });

    it.each(['all', 'keep'] as const)(
      '%s: a published photo’s R2 keys and original go; another member’s stay',
      async (choice) => {
        const publish = mediaPublishJob({
          db: p.worker,
          env: {},
          quarantineDir: quarantine,
          originalsDir: originals,
          r2: c,
        });
        const gone = await pendingPhoto(p, quarantine);
        const kept = await pendingPhoto(p, quarantine);
        for (const ph of [gone, kept]) await publish({ media_id: ph.id }, { signal });
        expect(await listKeys(c)).toEqual(expect.arrayContaining([...gone.keys, ...kept.keys]));
        expect(existsSync(join(originals, gone.id))).toBe(true);

        await request(gone.userId, choice);
        await job(c)({ user_id: gone.userId }, { signal });
        const left = await listKeys(c);
        for (const k of gone.keys) expect(left).not.toContain(k);
        for (const k of kept.keys) expect(left).toContain(k);
        expect(existsSync(join(originals, gone.id))).toBe(false);
        expect(existsSync(join(originals, kept.id))).toBe(true);
        expect(await count('SELECT count(*) AS n FROM media WHERE id = $1', [gone.id])).toBe(0);
        for (const k of kept.keys) await c.delete(k);
      },
    );
  });
}

function randomUUIDv7(): string {
  const b = randomBytes(16);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x70;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
