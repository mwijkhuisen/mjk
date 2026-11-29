import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seal } from '../../src/auth/crypto.ts';
import { BUCKETS, hit } from '../../src/auth/limiter.ts';
import { memoryLogger } from '../../src/lib/log.ts';
import { MailError, type Mailer, memoryMailer } from '../../src/mail/mailer.ts';
import { aad, MAIL_MODERATION_JOB, type ModerationMail } from '../../src/mail/payloads.ts';
import { verifyReference } from '../../src/moderation/reference.ts';
import { mailJobs } from '../../src/worker/mail.ts';
import { type AuthDb, openAuthDb } from '../auth/fixtures.ts';
import { makeTestKeys } from '../auth/test-keys.ts';

// P3c WP1.7: the five moderation mails, as mjk_worker with the in-memory mailer. Rows are made as the superuser
// (the owner of the tables), the handler is called the way the worker loop calls it.

const BRAND = ['Test', 'Brand'].join('');
const ENV = {
  MJK_BRAND_NAME: BRAND,
  MJK_DOMAIN: 'example.test',
  MJK_CONTACT_EMAIL: 'help@example.test',
  MJK_MAIL_CAP: '100',
};
const EXPLANATION = 'EXPLANATION-unique-7731';
const NOTIFIER = 'NOTIFIERNAME-unique-4412';
const REMOVED = 'REMOVEDTEXT-unique-9085';
const FACTS = 'FACTS-unique-1294\nsecond line';
const keys = makeTestKeys();
const DAY = 86_400_000;

let a: AuthDb;
beforeAll(async () => {
  a = await openAuthDb();
}, 120_000);
afterAll(async () => {
  await a.close();
});
beforeEach(async () => {
  await a.admin.query('DELETE FROM job');
  await a.admin.query('DELETE FROM rate_limit');
  await a.admin.query('DELETE FROM notice');
  await a.admin.query('DELETE FROM moderation_action');
});

const q = (text: string, values: unknown[] = []) => a.admin.query(text, values);

async function run(
  mail: ModerationMail,
  id: string,
  env: Record<string, string | undefined> = {},
  mailer?: Mailer,
): Promise<{
  sent: ReturnType<ReturnType<typeof memoryMailer>['sent']>;
  lines: Record<string, unknown>[];
  r: unknown;
}> {
  const m = memoryMailer();
  const log = memoryLogger('worker');
  const handler = mailJobs({
    db: a.worker,
    keys,
    mailer: mailer ?? m.mailer,
    logger: log.logger,
    env: { ...ENV, ...env },
  })[MAIL_MODERATION_JOB];
  const r = await handler?.({ mail, id }, { signal: new AbortController().signal });
  return { sent: m.sent(), lines: log.lines(), r };
}

const NOTIFIER_EMAIL = 'notifier.secret@example.org';
async function notice(over: Record<string, unknown> = {}): Promise<string> {
  const v = {
    target_kind: 'review',
    target_id: '0192f3a0-0000-7000-8000-0000000000aa',
    category: 'privacy',
    explanation: EXPLANATION,
    notifier_name: NOTIFIER,
    notifier_email: NOTIFIER_EMAIL,
    good_faith: true,
    locale: 'nl',
    ...over,
  };
  const cols = Object.keys(v);
  const r = await q(
    `INSERT INTO notice (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`,
    Object.values(v),
  );
  return r.rows[0].id as string;
}
const decide = (id: string, decision: string, ago = '0 seconds') =>
  q(`UPDATE notice SET decision = $2, decided_at = now() - $3::interval WHERE id = $1`, [id, decision, ago]);

async function action(
  over: Record<string, unknown> = {},
): Promise<{ id: string; userId: string | null; email: string }> {
  const u = await a.newUser();
  const v = {
    target_kind: 'review',
    target_id: '0192f3a0-0000-7000-8000-0000000000bb',
    affected_user_id: u.id,
    type: 'remove',
    ground_kind: 'terms',
    ground_ref: 'spam',
    facts: FACTS,
    removed_text: REMOVED,
    ...over,
  };
  const cols = Object.keys(v);
  const r = await q(
    `INSERT INTO moderation_action (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`,
    Object.values(v),
  );
  return { id: r.rows[0].id as string, userId: v.affected_user_id as string | null, email: u.email };
}
const appeal = (kind: 'moderation_action' | 'notice', id: string, locale = 'nl') =>
  notice({
    category: 'appeal',
    target_kind: kind,
    target_id: id,
    notifier_name: null,
    notifier_email: null,
    good_faith: null,
    locale,
  });
const column = async (table: string, col: string, id: string) =>
  (await q(`SELECT ${col} AS v FROM ${table} WHERE id = $1`, [id])).rows[0]?.v as Date | null;
const waiting = async () =>
  (await q(`SELECT payload, run_at FROM job WHERE kind = $1 ORDER BY id`, [MAIL_MODERATION_JOB])).rows as {
    payload: { mail: string; id: string };
    run_at: Date;
  }[];
const END = `(date_trunc('month', now() AT TIME ZONE 'Europe/Amsterdam') + interval '1 month') AT TIME ZONE 'Europe/Amsterdam'`;
const monthEnd = async () => (await q(`SELECT ${END} AS e`)).rows[0].e as Date;
const mailSent = (n: number) =>
  q(
    `INSERT INTO rate_limit (bucket, key, window_start, window_end, count)
     VALUES ('mail_sent', 'site', date_trunc('month', now() AT TIME ZONE 'Europe/Amsterdam') AT TIME ZONE 'Europe/Amsterdam', ${END}, $1)`,
    [n],
  );
const noSecrets = (m: { subject: string; text: string }) => {
  for (const s of [EXPLANATION, NOTIFIER, REMOVED, NOTIFIER_EMAIL]) expect(`${m.subject}\n${m.text}`).not.toContain(s);
};

describe('receipt', () => {
  it('goes to the notifier with the reference and the page, and only once', async () => {
    const id = await notice({ target_id: '0192f3a0-0000-7000-8000-0000000000cc' });
    const { sent, r } = await run('receipt', id);
    expect(r).toBe('consumed');
    expect(sent).toHaveLength(1);
    const m = sent[0];
    expect(m?.to).toBe(NOTIFIER_EMAIL);
    expect(m?.text).toContain(`Referentie: ${id}`);
    expect(m?.text).toContain('https://example.test/reviews/0192f3a0-0000-7000-8000-0000000000cc');
    noSecrets(m as { subject: string; text: string });
    expect(await column('notice', 'ack_sent_at', id)).toBeInstanceOf(Date);
    expect((await run('receipt', id)).sent).toEqual([]);
  });

  it('links a profile by handle (/en first in English), and leaves the link out when the account is gone', async () => {
    const u = await a.newUser();
    const id = await notice({ target_kind: 'profile', target_id: u.id, locale: 'en' });
    const text = (await run('receipt', id)).sent[0]?.text;
    expect(text).toContain(`Reference: ${id}`);
    expect(text).toContain(`https://example.test/en/u/${u.handle}`);
    const gone = await a.newUser({ status: 'deleted' });
    const id2 = await notice({ target_kind: 'profile', target_id: gone.id });
    expect((await run('receipt', id2)).sent[0]?.text).not.toMatch(/https?:/);
  });

  it('leaves the link out when the photo is gone', async () => {
    const id = await notice({ target_kind: 'media', target_id: '0192f3a0-0000-7000-8000-0000000000dd' });
    expect((await run('receipt', id)).sent[0]?.text).not.toMatch(/https?:/);
  });

  it('sends nothing for an anonymous csam notice, an appeal or a missing notice', async () => {
    const csam = await notice({ category: 'csam', notifier_name: null, notifier_email: null });
    const ap = await appeal('notice', await notice());
    for (const id of [csam, ap, '0192f3a0-0000-7000-8000-0000000000ee']) {
      const { sent, r } = await run('receipt', id);
      expect(sent).toEqual([]);
      expect(r).toBe('consumed');
    }
    expect(await waiting()).toEqual([]);
  });

  it('is consumed unsent after 7 days, with one fixed log line', async () => {
    const id = await notice();
    await q(`UPDATE notice SET received_at = now() - interval '8 days' WHERE id = $1`, [id]);
    const { sent, lines, r } = await run('receipt', id);
    expect(r).toBe('consumed');
    expect(sent).toEqual([]);
    expect(lines.filter((l) => l.msg === 'mail_receipt_expired')).toHaveLength(1);
    expect(lines.find((l) => l.msg === 'mail_receipt_expired')).toMatchObject({ mail: 'receipt' });
    expect(JSON.stringify(lines)).not.toContain(NOTIFIER_EMAIL);
    expect(await waiting()).toEqual([]);
  });

  it('waits for the next window when anon_mail_site_day is full, spending no mail', async () => {
    for (let i = 0; i < BUCKETS.anonMailSiteDay.limit; i++) await hit(a.worker, BUCKETS.anonMailSiteDay, 'site');
    const id = await notice();
    const { sent, r } = await run('receipt', id);
    expect(r).toBe('consumed');
    expect(sent).toEqual([]);
    const w = await waiting();
    expect(w).toHaveLength(1);
    expect(w[0]?.payload).toEqual({ mail: 'receipt', id });
    const end = (await q(`SELECT window_end FROM rate_limit WHERE bucket = $1`, [BUCKETS.anonMailSiteDay.name])).rows[0]
      .window_end as Date;
    expect(w[0]?.run_at.getTime()).toBe(end.getTime());
    expect(await column('notice', 'ack_sent_at', id)).toBeNull();
  });
  it('the 11th receipt of a day waits while sign-ups still have room in the shared bucket', async () => {
    const count = async (bucket: string) =>
      Number((await q(`SELECT count FROM rate_limit WHERE bucket = $1`, [bucket])).rows[0]?.count ?? 0);
    for (let i = 0; i < BUCKETS.receiptSiteDay.limit; i++) {
      const { sent } = await run('receipt', await notice({ notifier_email: `n${i}@example.org` }));
      expect(sent, `receipt ${i + 1}`).toHaveLength(1);
    }
    const id = await notice();
    const { sent, r } = await run('receipt', id);
    expect(r).toBe('consumed');
    expect(sent).toEqual([]);
    const w = await waiting();
    expect(w.map((j) => j.payload)).toEqual([{ mail: 'receipt', id }]);
    const end = (await q(`SELECT window_end FROM rate_limit WHERE bucket = $1`, [BUCKETS.receiptSiteDay.name])).rows[0]
      .window_end as Date;
    expect(w[0]?.run_at.getTime()).toBe(end.getTime());
    expect(await count(BUCKETS.anonMailSiteDay.name)).toBe(BUCKETS.receiptSiteDay.limit);
    // A sign-up's hit (as POST /auth/signup makes it) is still allowed.
    expect((await hit(a.worker, BUCKETS.anonMailSiteDay, 'site')).allowed).toBe(true);
  });

  it('a failed send gives both anonymous slots back and fails the job (P3c review L1)', async () => {
    const failing: Mailer = {
      async send() {
        throw new MailError('mail_unavailable');
      },
    };
    const id = await notice();
    await expect(run('receipt', id, {}, failing)).rejects.toMatchObject({ code: 'mail_unavailable' });
    for (const b of [BUCKETS.receiptSiteDay, BUCKETS.anonMailSiteDay]) {
      const r = await q(`SELECT count FROM rate_limit WHERE bucket = $1`, [b.name]);
      expect(r.rows[0]?.count, b.name).toBe(0);
    }
    expect(await column('notice', 'ack_sent_at', id)).toBeNull();
    // The retry sends it.
    expect((await run('receipt', id)).sent).toHaveLength(1);
  });

  it('a receipt refused by the shared bucket gives its share slot back', async () => {
    for (let i = 0; i < BUCKETS.anonMailSiteDay.limit; i++) await hit(a.worker, BUCKETS.anonMailSiteDay, 'site');
    expect((await run('receipt', await notice())).sent).toEqual([]);
    const r = await q(`SELECT count FROM rate_limit WHERE bucket = $1`, [BUCKETS.receiptSiteDay.name]);
    expect(r.rows[0]?.count).toBe(0);
  });
});

describe('decision', () => {
  it('names the outcome, the appeal link and the court, never the explanation or the notifier', async () => {
    const id = await notice({ locale: 'en' });
    await decide(id, 'action_taken');
    const { sent } = await run('decision', id);
    expect(sent).toHaveLength(1);
    const m = sent[0] as { to: string; subject: string; text: string };
    expect(m.to).toBe(NOTIFIER_EMAIL);
    expect(m.text).toContain(`(reference ${id})`);
    expect(m.text).toContain('We have taken action.');
    expect(m.text).toContain('court');
    noSecrets(m);
    const ref = m.text.match(/https:\/\/example\.test\/en\/appeal#(\S+)/)?.[1] as string;
    expect(verifyReference(keys, ref)).toEqual({ kind: 'notice', id });
    expect(await column('notice', 'decision_sent_at', id)).toBeInstanceOf(Date);
    expect((await run('decision', id)).sent).toEqual([]);
  });

  it('drops the appeal link once an appeal exists or the window has passed, and keeps the court line', async () => {
    const appealed = await notice();
    await decide(appealed, 'no_action');
    await appeal('notice', appealed);
    const late = await notice();
    await decide(late, 'no_action', '184 days');
    for (const id of [appealed, late]) {
      const m = (await run('decision', id)).sent[0];
      expect(m?.text).not.toContain('/bezwaar');
      expect(m?.text).toContain('rechter');
    }
    const open = await notice();
    await decide(open, 'no_action', '182 days');
    expect((await run('decision', open)).sent[0]?.text).toContain('https://example.test/bezwaar#');
  });

  it('sends nothing before a decision, to nobody, or for an appeal', async () => {
    const undecided = await notice();
    const csam = await notice({ category: 'csam', notifier_name: null, notifier_email: null });
    await decide(csam, 'no_action');
    const ap = await appeal('notice', undecided);
    await decide(ap, 'appeal_denied');
    for (const id of [undecided, csam, ap]) expect((await run('decision', id)).sent).toEqual([]);
  });
});

describe('sor', () => {
  it('goes to the member in their language with the facts, never the removed text, and with a verifying appeal link', async () => {
    const act = await action();
    await q(`UPDATE app_user SET settings = '{"locale":"en"}' WHERE id = $1`, [act.userId]);
    const { sent } = await run('sor', act.id);
    expect(sent).toHaveLength(1);
    const m = sent[0] as { to: string; subject: string; text: string };
    expect(m.to).toBe(act.email);
    expect(m.text).toContain('Your review was removed.');
    expect(m.text).toContain('spam or advertising');
    expect(m.text).toContain(FACTS);
    expect(m.text).toContain('not made automatically');
    expect(m.text).toContain('court');
    noSecrets(m);
    const ref = m.text.match(/https:\/\/example\.test\/en\/appeal#(\S+)/)?.[1] as string;
    expect(verifyReference(keys, ref)).toEqual({ kind: 'action', id: act.id });
    expect(await column('moderation_action', 'sor_sent_at', act.id)).toBeInstanceOf(Date);
    expect((await run('sor', act.id)).sent).toEqual([]);
  });

  it('defaults to Dutch, shows the end of a ban, and a banned member gets it', async () => {
    const u = await a.newUser({ status: 'banned' });
    const act = await action({
      affected_user_id: u.id,
      target_kind: 'user',
      target_id: u.id,
      type: 'ban',
      removed_text: null,
      until: new Date(Date.now() + 30 * DAY),
    });
    const m = (await run('sor', act.id)).sent[0];
    expect(m?.to).toBe(u.email);
    expect(m?.text).toContain('Je account is geblokkeerd.');
    expect(m?.text).toContain('De blokkade duurt tot');
    expect(m?.text).toContain('automatisch genomen');
  });

  it('drops the appeal link once appealed or past the window', async () => {
    const appealed = await action();
    await appeal('moderation_action', appealed.id);
    const late = await action();
    await q(`UPDATE moderation_action SET created_at = now() - interval '184 days' WHERE id = $1`, [late.id]);
    for (const act of [appealed, late]) expect((await run('sor', act.id)).sent[0]?.text).not.toContain('/bezwaar');
  });

  it('sends nothing for a deleted member, an erased one or an action without a statement', async () => {
    const u = await a.newUser({ status: 'deleted' });
    const deleted = await action({ affected_user_id: u.id });
    const erased = await action({ affected_user_id: null });
    const plain = await action({
      type: 'restore',
      ground_kind: null,
      ground_ref: null,
      facts: null,
      removed_text: null,
    });
    for (const act of [deleted, erased, plain]) {
      const { sent, r } = await run('sor', act.id);
      expect(sent).toEqual([]);
      expect(r).toBe('consumed');
    }
  });
});

describe('appeal_decision', () => {
  it('goes to the member whose action was appealed, in the appeal language', async () => {
    const act = await action();
    const ap = await appeal('moderation_action', act.id, 'en');
    await decide(ap, 'appeal_granted');
    const { sent } = await run('appeal_decision', ap);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(act.email);
    expect(sent[0]?.text).toContain('will undo the decision where that is possible');
    expect(sent[0]?.text).not.toContain('reversed');
    expect(sent[0]?.text).toContain('court');
    expect(await column('notice', 'decision_sent_at', ap)).toBeInstanceOf(Date);
    expect((await run('appeal_decision', ap)).sent).toEqual([]);
  });

  it('goes to the notifier of an appealed notice, and nowhere when there is none or the member is gone', async () => {
    const n = await notice();
    const ap = await appeal('notice', n);
    await decide(ap, 'appeal_denied');
    const m = (await run('appeal_decision', ap)).sent[0];
    expect(m?.to).toBe(NOTIFIER_EMAIL);
    expect(m?.text).toContain('het besluit blijft staan');
    noSecrets(m as { subject: string; text: string });

    const anon = await notice({ category: 'csam', notifier_name: null, notifier_email: null });
    const ap2 = await appeal('notice', anon);
    await decide(ap2, 'appeal_denied');
    const gone = await a.newUser({ status: 'deleted' });
    const act = await action({ affected_user_id: gone.id });
    const ap3 = await appeal('moderation_action', act.id);
    await decide(ap3, 'appeal_granted');
    const open = await appeal('notice', await notice());
    for (const id of [ap2, ap3, open]) expect((await run('appeal_decision', id)).sent).toEqual([]);
  });
});

describe('urgent_alert', () => {
  it('tells an active admin to open the admin site and holds no notice content', async () => {
    const admin = await a.newUser({ role: 'admin' });
    await q(`UPDATE app_user SET settings = '{"locale":"en"}' WHERE id = $1`, [admin.id]);
    await notice({ category: 'csam', explanation: EXPLANATION, notifier_name: null, notifier_email: null });
    const { sent } = await run('urgent_alert', admin.id);
    expect(sent).toHaveLength(1);
    const m = sent[0] as { to: string; subject: string; text: string };
    expect(m.to).toBe(admin.email);
    expect(m.text).toContain('https://admin.example.test/');
    expect(m.text.match(/https?:\/\/\S+/g)).toEqual(['https://admin.example.test/']);
    expect(`${m.subject}${m.text}`).not.toMatch(/csam|review|profile|photo|privacy|0192f3a0/i);
    noSecrets(m);
  });

  it('is not sent to an account that is not active', async () => {
    const banned = await a.newUser({ role: 'admin', status: 'banned' });
    expect((await run('urgent_alert', banned.id)).sent).toEqual([]);
  });
});

describe('the monthly cap', () => {
  it('makes every moderation mail but the alert wait until the end of the cap month, and counts none of them', async () => {
    await mailSent(7); // 70 % of 10
    const env = { MJK_MAIL_CAP: '10' };
    const n = await notice();
    await decide(n, 'action_taken');
    const act = await action();
    const ap = await appeal('moderation_action', act.id);
    await decide(ap, 'appeal_granted');
    const jobs: [ModerationMail, string][] = [
      ['receipt', n],
      ['decision', n],
      ['sor', act.id],
      ['appeal_decision', ap],
    ];
    for (const [mail, id] of jobs) {
      const { sent, r, lines } = await run(mail, id, env);
      expect(r, mail).toBe('consumed');
      expect(sent, mail).toEqual([]);
      expect(
        lines.some((l) => l.msg === 'mail_cap_reached'),
        mail,
      ).toBe(true);
    }
    const w = await waiting();
    expect(w.map((j) => j.payload)).toEqual(jobs.map(([mail, id]) => ({ mail, id })));
    const end = await monthEnd();
    for (const j of w) expect(j.run_at.getTime()).toBe(end.getTime());
    // The cap check came first: the receipt spent no slot of the day's bucket.
    expect((await q(`SELECT 1 FROM rate_limit WHERE bucket = $1`, [BUCKETS.anonMailSiteDay.name])).rowCount).toBe(0);
    expect(await column('notice', 'ack_sent_at', n)).toBeNull();
    expect((await q(`SELECT count FROM rate_limit WHERE bucket = 'mail_sent'`)).rows[0].count).toBe(7);
  });

  it('drops the urgent alert over its tier with one fixed line, and never keeps it for later', async () => {
    await mailSent(7);
    const admin = await a.newUser({ role: 'admin' });
    const { sent, r, lines } = await run('urgent_alert', admin.id, { MJK_MAIL_CAP: '10' });
    expect(r).toBe('consumed');
    expect(sent).toEqual([]);
    expect(lines.filter((l) => l.msg === 'mail_alert_dropped')).toEqual([
      expect.objectContaining({ mail: 'urgent_alert' }),
    ]);
    expect(JSON.stringify(lines)).not.toContain(admin.email);
    expect(await waiting()).toEqual([]);
    // Under its tier it goes.
    await q(`UPDATE rate_limit SET count = 6 WHERE bucket = 'mail_sent'`);
    expect((await run('urgent_alert', admin.id, { MJK_MAIL_CAP: '10' })).sent).toHaveLength(1);
  });

  it('a receipt waits at 50 % of the cap while a statement of reasons still goes at 60 %', async () => {
    const env = { MJK_MAIL_CAP: '10' };
    await mailSent(5);
    const n = await notice();
    const { sent, lines } = await run('receipt', n, env);
    expect(sent).toEqual([]);
    expect(lines.some((l) => l.msg === 'mail_cap_reached')).toBe(true);
    expect((await waiting())[0]?.run_at.getTime()).toBe((await monthEnd()).getTime());
    await q(`UPDATE rate_limit SET count = 6 WHERE bucket = 'mail_sent'`);
    const act = await action();
    expect((await run('sor', act.id, env)).sent).toHaveLength(1);
  });

  it('keeps 30 % for sign-in codes: at 70 % a moderation mail waits and a code still goes', async () => {
    await mailSent(7);
    const env = { MJK_MAIL_CAP: '10' };
    const n = await notice();
    expect((await run('receipt', n, env)).sent).toEqual([]);

    const u = await a.newUser();
    const code = (
      await q(
        `INSERT INTO email_code (email, purpose, code_hmac, expires_at)
         VALUES ($1, 'signin', $2, now() + interval '10 minutes') RETURNING id`,
        [u.email, randomBytes(32)],
      )
    ).rows[0].id as string;
    const m = memoryMailer();
    const handler = mailJobs({
      db: a.worker,
      keys,
      mailer: m.mailer,
      logger: memoryLogger('worker').logger,
      env: { ...ENV, ...env },
    }).mail_code;
    await handler?.(
      { email_code_id: code, locale: 'nl', sealed: seal(keys.code_seal, '123456', aad.code(code)) },
      { signal: new AbortController().signal },
    );
    expect(m.sent()).toHaveLength(1);
    expect(m.sent()[0]?.to).toBe(u.email);
  });
});
