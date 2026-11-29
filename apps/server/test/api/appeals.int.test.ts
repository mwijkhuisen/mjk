import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSession } from '../../src/auth/session.ts';
import { signReference } from '../../src/moderation/reference.ts';
import { accountsApp } from '../auth/app.ts';
import { makeTestKeys } from '../auth/test-keys.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';
import { memberWithReview } from '../reviews/fixtures.ts';

// P3c WP1.5: POST /appeals over the real api app as mjk_api. An action reference and a notice reference are
// accepted; every other reference (forged, truncated, another key's, a restore or unban, an undecided notice, an
// appeal's own, a closed window) gives the same 422; a second appeal is a 409. Fixtures are the superuser's.

let p: PassportDb;
let t: ReturnType<typeof accountsApp>;
let museumId: string;
let n = 0;
const fresh = () => {
  n += 1;
  return `198.18.${n}.9`;
};

beforeAll(async () => {
  p = await openPassportDb();
  t = accountsApp(p);
  museumId = (await p.visible(5)).id;
}, 180_000);
afterAll(() => p?.close());

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await p.admin.query(sql, params)).rows as T[];

/** A `remove` action on a member's review (a statement of reasons applies). */
async function removal(): Promise<{ id: string; userId: string }> {
  const m = await memberWithReview(p, museumId);
  const r = await q<{ id: string }>(
    `INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type, ground_kind, ground_ref, facts)
     VALUES ('review', $1, $2, 'remove', 'terms', 'spam', 'Reclame.') RETURNING id`,
    [m.reviewId, m.userId],
  );
  return { id: r[0]?.id as string, userId: m.userId };
}

/** A notice, decided when `decided` is true. */
async function notice(decided: boolean): Promise<string> {
  const r = await q<{ id: string }>(
    `INSERT INTO notice (target_kind, target_id, category, explanation, notifier_name, notifier_email, good_faith, locale,
       decision, decided_at)
     VALUES ('review', gen_random_uuid(), 'privacy', 'Mijn adres.', 'Jan', 'jan@example.org', true, 'nl', $1,
       CASE WHEN $1::text IS NULL THEN NULL ELSE now() END) RETURNING id`,
    [decided ? 'no_action' : null],
  );
  return r[0]?.id as string;
}

const appeal = (reference: string, over: Record<string, unknown> = {}, peer = fresh()) =>
  t.req('/appeals', { peer, body: { reference, explanation: 'Dit was geen reclame.', locale: 'nl', ...over } });
const BAD = 'A'.repeat(67);
const INVALID = { error: 'invalid', fields: ['reference'] };
const expectInvalid = async (res: Response, what: string) => {
  expect(res.status, what).toBe(422);
  expect(await res.json(), what).toEqual(INVALID);
};
const appeals = async (kind: string, id: string) =>
  q('SELECT * FROM notice WHERE category = $3 AND target_kind = $1 AND target_id = $2', [kind, id, 'appeal']);

describe('POST /appeals', () => {
  it('an action reference is accepted: 202 {}, stored as an anonymous appeal of that action', async () => {
    const a = await removal();
    const res = await appeal(signReference(t.keys, 'action', a.id));
    expect(res.status).toBe(202);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({});
    const rows = await appeals('moderation_action', a.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      category: 'appeal',
      explanation: 'Dit was geen reclame.',
      locale: 'nl',
      notifier_name: null,
      notifier_email: null,
      good_faith: null,
      decision: null,
    });
  });

  it('a decided notice reference is accepted, stored against that notice', async () => {
    const id = await notice(true);
    const res = await appeal(signReference(t.keys, 'notice', id), { locale: 'en' });
    expect(res.status).toBe(202);
    expect(await appeals('notice', id)).toMatchObject([{ locale: 'en', category: 'appeal' }]);
  });

  it('a second appeal of the same target is a 409 and adds nothing', async () => {
    const a = await removal();
    const ref = signReference(t.keys, 'action', a.id);
    expect((await appeal(ref)).status).toBe(202);
    const again = await appeal(ref);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'conflict' });
    expect(await appeals('moderation_action', a.id)).toHaveLength(1);
    const id = await notice(true);
    expect((await appeal(signReference(t.keys, 'notice', id))).status).toBe(202);
    expect((await appeal(signReference(t.keys, 'notice', id))).status).toBe(409);
  });

  it('every bad reference gives the same 422, and stores nothing', async () => {
    const a = await removal();
    const good = signReference(t.keys, 'action', a.id);
    const flipped = `${good.slice(0, -2)}${good.endsWith('AA') ? 'BB' : 'AA'}`;
    const other = signReference(makeTestKeys(), 'action', a.id);
    // Actions without a statement of reasons.
    const m = await memberWithReview(p, museumId);
    const restore = (
      await q<{ id: string }>(
        "INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type) VALUES ('review', $1, $2, 'restore') RETURNING id",
        [m.reviewId, m.userId],
      )
    )[0]?.id as string;
    const unban = (
      await q<{ id: string }>(
        "INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type) VALUES ('user', $1, $1, 'unban') RETURNING id",
        [m.userId],
      )
    )[0]?.id as string;
    // A notice that is undecided, and an appeal (decided or not) as the target of an appeal.
    const undecided = await notice(false);
    const own = await notice(true);
    expect((await appeal(signReference(t.keys, 'notice', own))).status).toBe(202);
    const ownAppeal = (await appeals('notice', own))[0]?.id as string;
    await q("UPDATE notice SET decision = 'appeal_denied', decided_at = now() WHERE id = $1", [ownAppeal]);
    const unknown = '0198f0a0-0000-7000-8000-000000000001';
    const cases: [string, string][] = [
      ['forged tag', flipped],
      ['truncated', good.slice(0, 40)],
      ['empty', ''],
      ['another key', other],
      ['a restore action', signReference(t.keys, 'action', restore)],
      ['an unban action', signReference(t.keys, 'action', unban)],
      ['an undecided notice', signReference(t.keys, 'notice', undecided)],
      ["an appeal's own reference", signReference(t.keys, 'notice', ownAppeal)],
      ['an action id as a notice', signReference(t.keys, 'notice', a.id)],
      ['a notice id as an action', signReference(t.keys, 'action', own)],
      ['an unknown action', signReference(t.keys, 'action', unknown)],
      ['an unknown notice', signReference(t.keys, 'notice', unknown)],
    ];
    const before = (await q<{ n: string }>('SELECT count(*) AS n FROM notice'))[0]?.n;
    for (const [what, ref] of cases) await expectInvalid(await appeal(ref), what);
    expect((await q<{ n: string }>('SELECT count(*) AS n FROM notice'))[0]?.n).toBe(before);
  });

  it('a closed window (183 days) is the same 422; just inside it is accepted', async () => {
    const old = await removal();
    await q("UPDATE moderation_action SET created_at = now() - interval '183 days' WHERE id = $1", [old.id]);
    await expectInvalid(await appeal(signReference(t.keys, 'action', old.id)), 'an action 183 days old');
    const inside = await removal();
    await q("UPDATE moderation_action SET created_at = now() - interval '182 days 23 hours' WHERE id = $1", [
      inside.id,
    ]);
    expect((await appeal(signReference(t.keys, 'action', inside.id))).status).toBe(202);
    const oldNotice = await notice(true);
    await q("UPDATE notice SET decided_at = now() - interval '184 days' WHERE id = $1", [oldNotice]);
    await expectInvalid(await appeal(signReference(t.keys, 'notice', oldNotice)), 'a notice decided 184 days ago');
  });

  it('the body: an unknown key or a missing explanation → 422, no body → 400; the 11th from one /24 → 429', async () => {
    const a = await removal();
    const ref = signReference(t.keys, 'action', a.id);
    expect((await appeal(ref, { extra: 1 })).status).toBe(422);
    expect((await appeal(ref, { explanation: '' })).status).toBe(422);
    expect((await t.req('/appeals', { peer: fresh(), method: 'POST' })).status).toBe(400);
    const prefix = '192.0.10';
    for (let i = 1; i <= 10; i++) expect((await appeal(BAD, {}, `${prefix}.${i}`)).status).toBe(422);
    expect((await appeal(BAD, {}, `${prefix}.99`)).status).toBe(429);
  });

  it('shares the 10-a-day limit with notices (the same bucket and key)', async () => {
    const a = await removal();
    const peer = '192.0.11.1';
    await q("DELETE FROM rate_limit WHERE bucket = 'notice_prefix_day'");
    for (let i = 1; i <= 9; i++) expect((await appeal(BAD, {}, `192.0.11.${i}`)).status).toBe(422);
    expect((await appeal(signReference(t.keys, 'action', a.id), {}, peer)).status).toBe(202);
    expect((await appeal(BAD, {}, '192.0.11.50')).status).toBe(429);
  });
});

// A§18: the authorization table. The route needs no session: the reference is the secret, so every actor gets the
// same answer (with a valid reference 202, without one 422) and the admin host a 404.
describe('the /appeals authorization table', () => {
  it.each([
    ['anonymous', 202],
    ['member', 202],
    ['another member (the reference, not the session, decides)', 202],
    ['banned (a session that no longer counts)', 202],
    ['terms not accepted', 202],
    ['moderator', 202],
    ['admin', 202],
    ['admin host', 404],
  ] as const)('%s → %i', async (actor, status) => {
    const a = await removal();
    const role = actor === 'moderator' ? 'moderator' : actor === 'admin' ? 'admin' : 'user';
    const u = actor === 'member' ? { id: a.userId } : await p.newUser({ role });
    const headers: Record<string, string> = {};
    if (actor !== 'anonymous' && actor !== 'admin host') {
      const { token } = await startSession(p.db, { userId: u.id, host: 'public', method: 'code', sentToken: null });
      if (actor.startsWith('banned')) await q("UPDATE app_user SET status = 'banned' WHERE id = $1", [u.id]);
      if (actor === 'terms not accepted')
        await q("UPDATE app_user SET terms_version = '2000-01-01' WHERE id = $1", [u.id]);
      headers.cookie = `__Host-mjk_sid=${token}`;
    }
    const body = {
      reference: signReference(t.keys, 'action', a.id),
      explanation: 'Dit was geen reclame.',
      locale: 'nl',
    };
    const res = await t.req('/appeals', {
      peer: fresh(),
      body,
      headers,
      ...(actor === 'admin host' ? { host: 'admin.mjk.test' } : {}),
    });
    expect(res.status).toBe(status);
    // Without a valid reference it is the one 422, whoever asks.
    if (status === 202) {
      expect((await t.req('/appeals', { peer: fresh(), body: { ...body, reference: BAD }, headers })).status).toBe(422);
    }
  });
});
