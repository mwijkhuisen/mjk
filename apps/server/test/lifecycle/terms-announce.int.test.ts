import { TERMS_VERSION } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryLogger } from '../../src/lib/log.ts';
import { BATCH, TERMS_ANNOUNCE_JOB, termsAnnounceJob } from '../../src/lifecycle/terms.ts';
import { memoryMailer } from '../../src/mail/mailer.ts';
import { MAIL_TERMS_CHANGED_JOB } from '../../src/mail/payloads.ts';
import { mailJobs } from '../../src/worker/mail.ts';
import { type Harness, openHarness } from '../admin/harness.ts';
import { type AuthDb, openAuthDb } from '../auth/fixtures.ts';
import { makeTestKeys } from '../auth/test-keys.ts';

// P3d WP7 (owner Q8): `terms_announce` mails the members who have not accepted the current terms, 10 per run,
// and queues itself again with a cursor; `mail_terms_changed` waits for the month's end over the cap.

const OLD = '2026-11-27';
const signal = new AbortController().signal;
const ENV = {
  MJK_BRAND_NAME: ['Test', 'Brand'].join(''),
  MJK_DOMAIN: 'example.test',
  MJK_CONTACT_EMAIL: 'owner@example.test',
  MJK_MAIL_CAP: '300',
};

let a: AuthDb;
beforeAll(async () => {
  a = await openAuthDb();
}, 120_000);
afterAll(async () => {
  await a?.close();
});

const rows = async (kind: string) =>
  (await a.admin.query(`SELECT id, payload, run_at > now() AS later FROM job WHERE kind = $1 ORDER BY id`, [kind]))
    .rows;
const old = async (status = 'active') => {
  const u = await a.newUser({ status });
  await a.admin.query('UPDATE app_user SET terms_version = $2 WHERE id = $1', [u.id, OLD]);
  return u;
};

describe('the terms_announce job', () => {
  it('mails only active members on an old version, 10 a run, and chains itself by cursor', async () => {
    await a.admin.query('DELETE FROM job');
    await a.admin.query('DELETE FROM app_user');
    const want = new Set<string>();
    for (let i = 0; i < 25; i++) want.add((await old()).id);
    await old('banned');
    await old('deleted');
    await a.newUser(); // already on the current version

    const run = termsAnnounceJob(a.worker);
    let payload: unknown = {};
    const seen: string[] = [];
    for (let n = 1; n <= 3; n++) {
      await a.admin.query(`DELETE FROM job WHERE kind = $1`, [MAIL_TERMS_CHANGED_JOB]);
      expect(await run(payload, { signal })).toBe('consumed');
      const mails = await rows(MAIL_TERMS_CHANGED_JOB);
      expect(mails).toHaveLength(n < 3 ? BATCH : 5);
      for (const m of mails) {
        expect(Object.keys(m.payload).sort()).toEqual(['locale', 'user_id']);
        seen.push(m.payload.user_id);
      }
      const next = await rows(TERMS_ANNOUNCE_JOB);
      if (n < 3) {
        expect(next).toHaveLength(1);
        expect(next[0]?.later).toBe(true);
        payload = next[0]?.payload;
        expect(payload).toEqual({ after: expect.stringMatching(/^[0-9a-f-]{36}$/) });
        await a.admin.query(`DELETE FROM job WHERE kind = $1`, [TERMS_ANNOUNCE_JOB]);
      } else {
        expect(next).toEqual([]); // a short batch is the last one
      }
    }
    expect(new Set(seen)).toEqual(want);
    expect(seen).toHaveLength(25);
  });

  it('the mail goes to an active member who has not accepted, and to nobody else', async () => {
    const mem = memoryMailer();
    const jobs = mailJobs({
      db: a.worker,
      keys: makeTestKeys(),
      mailer: mem.mailer,
      logger: memoryLogger().logger,
      env: ENV,
    });
    const go = jobs[MAIL_TERMS_CHANGED_JOB];
    const stale = await old();
    const current = await a.newUser();
    const banned = await old('banned');
    const accepted = await old();
    await go?.({ user_id: stale.id, locale: 'en' }, { signal });
    await go?.({ user_id: current.id, locale: 'nl' }, { signal });
    await go?.({ user_id: banned.id, locale: 'nl' }, { signal });
    await a.admin.query('UPDATE app_user SET terms_version = $2 WHERE id = $1', [accepted.id, TERMS_VERSION]);
    await go?.({ user_id: accepted.id, locale: 'nl' }, { signal });
    const sent = mem.sent();
    expect(sent.map((s) => s.to)).toEqual([stale.email]);
    expect(sent[0]?.text).toContain('https://example.test/en/terms');
  });

  it('waits for the next month over the cap instead of dropping', async () => {
    const mem = memoryMailer();
    const jobs = mailJobs({
      db: a.worker,
      keys: makeTestKeys(),
      mailer: mem.mailer,
      logger: memoryLogger().logger,
      env: { ...ENV, MJK_MAIL_CAP: '1' },
    });
    const u = await old();
    await a.admin.query(`DELETE FROM job WHERE kind = $1`, [MAIL_TERMS_CHANGED_JOB]);
    expect(await jobs[MAIL_TERMS_CHANGED_JOB]?.({ user_id: u.id, locale: 'nl' }, { signal })).toBe('consumed');
    expect(mem.sent()).toEqual([]);
    const again = await rows(MAIL_TERMS_CHANGED_JOB);
    expect(again).toHaveLength(1);
    expect(again[0]?.later).toBe(true);
    expect(again[0]?.payload).toEqual({ user_id: u.id, locale: 'nl' });
  });
});

describe('admin terms announce', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await openHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it('queues one job, a second while it is open queues none, and prints how many have not accepted', async () => {
    const owner = (await import('pg')).default;
    const c = new owner.Client({ connectionString: h.db.urls.admin });
    await c.connect();
    for (let i = 0; i < 3; i++) {
      await c.query(
        `INSERT INTO app_user (email, email_verified_at, handle, display_name, age_confirmed_at, terms_version, terms_accepted_at)
         VALUES ($1, now(), $2, 'M', now(), $3, now())`,
        [`t${i}@example.org`, `terms_${i}`, i === 0 ? TERMS_VERSION : OLD],
      );
    }
    const first = await h.admin('terms', 'announce');
    expect(first).toEqual({ code: 0, err: [], out: ['terms_announce queued', '2 members have not accepted'] });
    const second = await h.admin('terms', 'announce');
    expect(second.out).toEqual(['terms_announce is already queued or running', '2 members have not accepted']);
    const n = await c.query(`SELECT count(*)::int AS n FROM job WHERE kind = $1`, [TERMS_ANNOUNCE_JOB]);
    expect(n.rows[0].n).toBe(1);
    await c.end();
  });
});
