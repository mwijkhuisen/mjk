import { ReportAccepted } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountsApp, altchaPayload } from '../auth/app.ts';
import { openPhotos, type PhotosFixture } from '../media/photos.ts';
import { memberWithReview } from '../reviews/fixtures.ts';

// P3c WP1.5: POST /reports over the real api app as mjk_api, with the real grants. Every target kind, the csam
// notice without a name or an email, the admins' alert and its 6-hour limit, a target that is not public now, the
// ALTCHA, the per-prefix limit and the body's shape. Each test uses its own IP prefix.

let ph: PhotosFixture;
let t: ReturnType<typeof accountsApp>;
let museumId: string;
let n = 0;
const fresh = () => {
  n += 1;
  return `198.51.${100 + n}.9`;
};

beforeAll(async () => {
  ph = await openPhotos();
  t = accountsApp(ph.p);
  museumId = (await ph.p.visible(4)).id;
}, 180_000);
afterAll(() => ph?.close());

// Each notice its own address by default: at most 3 receipts a day go to one address.
let mails = 0;
const base = async (over: Record<string, unknown> = {}) => ({
  target_kind: 'review',
  target_id: '00000000-0000-4000-8000-000000000000',
  category: 'privacy',
  explanation: 'Dit bevat mijn adres.',
  name: 'Jan Notifier',
  email: `jan.notifier.${++mails}@example.org`,
  good_faith: true,
  altcha: await altchaPayload(t.req),
  locale: 'nl',
  ...over,
});
const send = async (
  over: Record<string, unknown> = {},
  peer = fresh(),
  extra: { host?: string; cookie?: string } = {},
) => t.req('/reports', { peer, body: await base(over), ...extra });

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await ph.p.admin.query(sql, params)).rows as T[];
const noticeOf = async (id: string) => (await q('SELECT * FROM notice WHERE id = $1', [id]))[0];
const jobs = (mail: string, id: string) =>
  q("SELECT 1 FROM job WHERE kind = 'mail_moderation' AND payload = $1::jsonb", [JSON.stringify({ mail, id })]);
const resetUrgent = () => q("DELETE FROM rate_limit WHERE bucket = 'urgent_alert_site'");
const alerts = async () =>
  Number(
    (
      await q<{ n: string }>(
        "SELECT count(*) AS n FROM job WHERE kind = 'mail_moderation' AND payload->>'mail' = 'urgent_alert'",
      )
    )[0]?.n,
  );

describe('POST /reports', () => {
  it('a review: the notice row, the receipt job, the 202 and its reference', async () => {
    const m = await memberWithReview(ph.p, museumId);
    const res = await send({ target_kind: 'review', target_id: m.reviewId, email: 'jan.notifier@example.org' });
    expect(res.status).toBe(202);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const { reference } = ReportAccepted.parse(await res.json());
    expect(await noticeOf(reference)).toMatchObject({
      target_kind: 'review',
      target_id: m.reviewId,
      category: 'privacy',
      explanation: 'Dit bevat mijn adres.',
      notifier_name: 'Jan Notifier',
      notifier_email: 'jan.notifier@example.org',
      good_faith: true,
      locale: 'nl',
      decision: null,
    });
    expect(await jobs('receipt', reference)).toHaveLength(1);
  });

  it('a photo (approved, on a visible review)', async () => {
    const m = await memberWithReview(ph.p, museumId);
    const { id } = await ph.photo({ userId: m.userId, museumId, reviewId: m.reviewId, state: 'approved' });
    const res = await send({ target_kind: 'media', target_id: id, category: 'portrait' });
    expect(res.status).toBe(202);
    const { reference } = ReportAccepted.parse(await res.json());
    expect(await noticeOf(reference)).toMatchObject({ target_kind: 'media', target_id: id, category: 'portrait' });
    expect(await jobs('receipt', reference)).toHaveLength(1);
  });

  it("a profile: the notice stores the member's user id, not the handle", async () => {
    const m = await memberWithReview(ph.p, museumId);
    const res = await send({ target_kind: 'profile', target_id: m.handle, category: 'defamation' });
    expect(res.status).toBe(202);
    const { reference } = ReportAccepted.parse(await res.json());
    expect(await noticeOf(reference)).toMatchObject({ target_kind: 'profile', target_id: m.userId });
  });

  it('a signed-in member sends the same notice: the cookie is never read', async () => {
    const m = await memberWithReview(ph.p, museumId);
    const token = await ph.t.signIn(m.userId);
    const res = await send({ target_kind: 'review', target_id: m.reviewId }, fresh(), { cookie: token });
    expect(res.status).toBe(202);
    const { reference } = ReportAccepted.parse(await res.json());
    const row = await noticeOf(reference);
    expect(JSON.stringify(row)).not.toContain(m.userId);
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it('the 4th notice with one email in a day is 202 and queues no receipt; another email still queues one', async () => {
    const m = await memberWithReview(ph.p, museumId);
    const email = 'same.notifier@example.org';
    const refs: string[] = [];
    for (let i = 1; i <= 4; i++) {
      const res = await send({ target_id: m.reviewId, email });
      expect(res.status, `notice ${i}`).toBe(202);
      refs.push(ReportAccepted.parse(await res.json()).reference);
    }
    for (const ref of refs.slice(0, 3)) expect(await jobs('receipt', ref)).toHaveLength(1);
    const fourth = refs[3] as string;
    expect(await jobs('receipt', fourth)).toHaveLength(0);
    expect(await noticeOf(fourth)).toMatchObject({ notifier_email: email });
    // The table holds the address's HMAC, never the address.
    expect(JSON.stringify(await q('SELECT key FROM rate_limit'))).not.toContain(email);
    const other = await send({ target_id: m.reviewId, email: 'other.notifier@example.org' });
    expect(other.status).toBe(202);
    expect(await jobs('receipt', ReportAccepted.parse(await other.json()).reference)).toHaveLength(1);
  });

  it('csam without a name and an email: accepted, stored with none, and no receipt job', async () => {
    await resetUrgent();
    const m = await memberWithReview(ph.p, museumId);
    const body = await base({ target_kind: 'review', target_id: m.reviewId, category: 'csam' });
    delete (body as Record<string, unknown>).name;
    delete (body as Record<string, unknown>).email;
    const res = await t.req('/reports', { peer: fresh(), body });
    expect(res.status).toBe(202);
    const { reference } = ReportAccepted.parse(await res.json());
    expect(await noticeOf(reference)).toMatchObject({ category: 'csam', notifier_name: null, notifier_email: null });
    expect(await jobs('receipt', reference)).toHaveLength(0);
  });

  it('threat and csam queue one urgent_alert per active admin, and a second one within 6 hours queues none', async () => {
    await resetUrgent();
    const a1 = await ph.p.newUser({ role: 'admin' });
    const a2 = await ph.p.newUser({ role: 'admin' });
    const gone = await ph.p.newUser({ role: 'admin', status: 'banned' });
    const mod = await ph.p.newUser({ role: 'moderator' });
    const m = await memberWithReview(ph.p, museumId);
    const start = await alerts();
    expect((await send({ target_kind: 'review', target_id: m.reviewId, category: 'threat' })).status).toBe(202);
    expect(await jobs('urgent_alert', a1.id)).toHaveLength(1);
    expect(await jobs('urgent_alert', a2.id)).toHaveLength(1);
    expect(await jobs('urgent_alert', gone.id)).toHaveLength(0);
    expect(await jobs('urgent_alert', mod.id)).toHaveLength(0);
    const mid = await alerts();
    expect(mid - start).toBeGreaterThanOrEqual(2);
    expect((await send({ target_kind: 'review', target_id: m.reviewId, category: 'csam' })).status).toBe(202);
    expect(await alerts()).toBe(mid);
    // An ordinary category never alerts.
    await resetUrgent();
    expect((await send({ target_kind: 'review', target_id: m.reviewId, category: 'copyright' })).status).toBe(202);
    expect(await alerts()).toBe(mid);
  });

  it('a target that is not public now is a 404 and leaves no notice', async () => {
    const before = (await q<{ n: string }>('SELECT count(*) AS n FROM notice'))[0]?.n;
    const removed = await memberWithReview(ph.p, museumId);
    await ph.p.admin.query("UPDATE review SET state = 'removed' WHERE id = $1", [removed.reviewId]);
    const pending = await memberWithReview(ph.p, museumId);
    const photo = await ph.photo({
      userId: pending.userId,
      museumId,
      reviewId: pending.reviewId,
      state: 'pending_review',
    });
    const restricted = await memberWithReview(ph.p, museumId);
    await ph.p.admin.query('UPDATE app_user SET profile_restricted_at = now() WHERE id = $1', [restricted.userId]);
    const banned = await memberWithReview(ph.p, museumId);
    await ph.p.admin.query("UPDATE app_user SET status = 'banned' WHERE id = $1", [banned.userId]);
    const random = '0198f0a0-0000-7000-8000-000000000001';
    for (const [target_kind, target_id] of [
      ['review', removed.reviewId],
      ['review', random],
      ['media', photo.id],
      ['media', random],
      ['profile', restricted.handle],
      ['profile', banned.handle],
      ['profile', 'no_such_member'],
    ] as const) {
      const res = await send({ target_kind, target_id });
      expect(res.status, `${target_kind} ${target_id}`).toBe(404);
      expect(await res.json()).toEqual({ error: 'not_found' });
    }
    expect((await q<{ n: string }>('SELECT count(*) AS n FROM notice'))[0]?.n).toBe(before);
  });

  it('ALTCHA: missing, reused and the admin host → 400 / 404', async () => {
    const m = await memberWithReview(ph.p, museumId);
    const body = await base({ target_id: m.reviewId });
    const noAltcha = { ...body } as Record<string, unknown>;
    delete noAltcha.altcha;
    const missing = await t.req('/reports', { peer: fresh(), body: noAltcha });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: 'bad_request', fields: ['altcha'] });
    const wrong = await send({
      target_id: m.reviewId,
      altcha: Buffer.from('{"challenge":{},"solution":{}}').toString('base64'),
    });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: 'bad_request', fields: ['altcha'] });
    expect((await t.req('/reports', { peer: fresh(), body })).status).toBe(202);
    const reused = await t.req('/reports', { peer: fresh(), body });
    expect(reused.status).toBe(400);
    expect(await reused.json()).toEqual({ error: 'bad_request', fields: ['altcha'] });
    // A solution for the other host class does not spend here; and the route does not exist on the admin host.
    const onAdmin = await t.req('/reports', {
      peer: fresh(),
      host: 'admin.mjk.test',
      body: await base({ target_id: m.reviewId }),
    });
    expect(onAdmin.status).toBe(404);
  });

  it('the 11th notice from one /24 → 429 with Retry-After; another prefix is unaffected', async () => {
    const m = await memberWithReview(ph.p, museumId);
    const prefix = `203.0.${113 + (n % 100)}`;
    n += 1;
    for (let i = 1; i <= 10; i++) {
      expect((await send({ target_id: m.reviewId }, `${prefix}.${i}`)).status, `notice ${i}`).toBe(202);
    }
    const eleventh = await send({ target_id: m.reviewId }, `${prefix}.99`);
    expect(eleventh.status).toBe(429);
    expect(Number(eleventh.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await send({ target_id: m.reviewId })).status).toBe(202);
  });

  it('an unknown key, `appeal` as the category, a bad email, a missing name or a bad target → 422; no body or bad JSON → 400', async () => {
    const m = await memberWithReview(ph.p, museumId);
    const id = m.reviewId;
    const invalid = async (over: Record<string, unknown>, drop: string[] = []) => {
      const body = (await base({ target_id: id, ...over })) as Record<string, unknown>;
      for (const k of drop) delete body[k];
      const res = await t.req('/reports', { peer: fresh(), body });
      expect(res.status, JSON.stringify(over)).toBe(422);
      return (await res.json()) as { error: string; fields?: string[] };
    };
    expect(await invalid({ extra: 1 })).toEqual({ error: 'invalid', fields: [] });
    expect((await invalid({ category: 'appeal' })).fields).toEqual(['category']);
    expect((await invalid({ email: 'not-an-email' })).fields).toEqual(['email']);
    expect((await invalid({}, ['name'])).fields).toEqual(['name']);
    expect((await invalid({ good_faith: false })).fields).toEqual(['good_faith']);
    expect((await invalid({ target_id: 'not-a-uuid' })).fields).toEqual(['target_id']);
    expect((await invalid({ explanation: '' })).fields).toEqual(['explanation']);
    expect((await invalid({ target_kind: 'museum' })).fields).toEqual(['target_kind']);
    const empty = await t.req('/reports', { peer: fresh(), method: 'POST' });
    expect([400, 415]).toContain(empty.status);
    const bad = await t.app.request('http://mjk.test/api/v1/reports', {
      method: 'POST',
      body: '{nope',
      headers: {
        host: 'mjk.test',
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
        'content-length': '5',
      },
    });
    expect(bad.status).toBe(400);
  });
});

// A§18: the authorization table. The route is public: every actor gets the same answer, and the admin host none.
describe('the /reports authorization table', () => {
  it.each([
    ['anonymous', 202],
    ['member', 202],
    ['another member', 202],
    ['banned (a session that no longer counts)', 202],
    ['terms not accepted', 202],
    ['moderator', 202],
    ['admin', 202],
    ['admin host', 404],
  ] as const)('%s → %i', async (actor, status) => {
    const m = await memberWithReview(ph.p, museumId);
    const role = actor === 'moderator' ? 'moderator' : actor === 'admin' ? 'admin' : 'user';
    const u = await ph.p.newUser({ role });
    let cookie: string | undefined;
    if (actor !== 'anonymous' && actor !== 'admin host') {
      cookie = await ph.t.signIn(u.id);
      if (actor.startsWith('banned'))
        await ph.p.admin.query("UPDATE app_user SET status = 'banned' WHERE id = $1", [u.id]);
      if (actor === 'terms not accepted')
        await ph.p.admin.query("UPDATE app_user SET terms_version = '2000-01-01' WHERE id = $1", [u.id]);
    }
    const res = await send({ target_id: m.reviewId }, fresh(), {
      ...(cookie === undefined ? {} : { cookie }),
      ...(actor === 'admin host' ? { host: 'admin.mjk.test' } : {}),
    });
    expect(res.status).toBe(status);
  });
});
