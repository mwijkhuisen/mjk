import { MeModeration } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSession } from '../../src/auth/session.ts';
import { verifyReference } from '../../src/moderation/reference.ts';
import { accountsApp } from '../auth/app.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';
import { memberWithReview } from '../reviews/fixtures.ts';

// P3c WP1.5: GET /me/moderation over the real api app as mjk_api. The member sees only their own statements of
// reasons, newest first, each with an appeal reference while the window is open and no appeal exists. Fixtures are
// the superuser's.

let p: PassportDb;
let t: ReturnType<typeof accountsApp>;
let museumId: string;
let n = 0;
const fresh = () => {
  n += 1;
  return `198.19.${n}.9`;
};

beforeAll(async () => {
  p = await openPassportDb();
  t = accountsApp(p);
  museumId = (await p.visible(6)).id;
}, 180_000);
afterAll(() => p?.close());

const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await p.admin.query(sql, params)).rows as T[];
const signIn = async (userId: string, host: 'public' | 'admin' = 'public') =>
  (await startSession(p.db, { userId, host, method: 'code', sentToken: null })).token;
const mine = async (token: string) => {
  const res = await t.req('/me/moderation', { cookie: token });
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('private, no-store');
  return MeModeration.parse(await res.json()).items;
};

async function action(userId: string, over: { type?: string; ago?: string; ground?: string } = {}) {
  const m = await memberWithReview(p, museumId);
  const type = over.type ?? 'remove';
  const r = await q<{ id: string }>(
    `INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type, ground_kind, ground_ref, facts, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now() - $8::interval) RETURNING id`,
    type === 'restore'
      ? ['review', m.reviewId, userId, type, null, null, null, over.ago ?? '0 seconds']
      : ['review', m.reviewId, userId, type, 'terms', over.ground ?? 'spam', 'Reclame.', over.ago ?? '0 seconds'],
  );
  return r[0]?.id as string;
}

describe('GET /me/moderation', () => {
  it('lists the own statements newest first, only SoR types, with a verifiable reference while the appeal is open', async () => {
    const u = await p.newUser();
    const other = await p.newUser();
    const oldest = await action(u.id, { ago: '3 days', ground: 'offensive' });
    const newest = await action(u.id, { ago: '1 hour', ground: 'spam' });
    await action(u.id, { type: 'restore' });
    await action(other.id);
    const items = await mine(await signIn(u.id));
    expect(items.map((i) => i.id)).toEqual([newest, oldest]);
    expect(items[0]).toMatchObject({
      type: 'remove',
      target_kind: 'review',
      ground_kind: 'terms',
      ground_ref: 'spam',
      facts: 'Reclame.',
    });
    for (const [item, id] of [
      [items[0], newest],
      [items[1], oldest],
    ] as const) {
      const ref = item?.appeal?.reference as string;
      expect(verifyReference(t.keys, ref)).toEqual({ kind: 'action', id });
      expect(item?.appeal?.until).toBeTruthy();
    }
    expect(await mine(await signIn(other.id))).toHaveLength(1);
    expect(await mine(await signIn((await p.newUser()).id))).toEqual([]);
  });

  it('no reference after an appeal, and none past the 183 days; the reference works at POST /appeals', async () => {
    const u = await p.newUser();
    const token = await signIn(u.id);
    const open = await action(u.id);
    const appealed = await action(u.id);
    const late = await action(u.id, { ago: '184 days' });
    const [first] = (await mine(token)).filter((i) => i.id === open);
    const res = await t.req('/appeals', {
      peer: fresh(),
      body: { reference: first?.appeal?.reference, explanation: 'Dit was geen reclame.', locale: 'nl' },
    });
    expect(res.status).toBe(202);
    const items = await mine(token);
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(Object.keys(byId).sort()).toEqual([open, appealed, late].sort());
    expect(byId[open]?.appeal).toBeNull();
    expect(byId[appealed]?.appeal?.reference).toBeTruthy();
    expect(byId[late]?.appeal).toBeNull();
  });

  it('a ban with an end date and an automated one come through the contract', async () => {
    const u = await p.newUser();
    await q(
      `INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type, ground_kind, ground_ref, automated, until)
       VALUES ('user', $1, $1, 'ban', 'terms', 'spam', true, now() + interval '7 days')`,
      [u.id],
    );
    const [item] = await mine(await signIn(u.id));
    expect(item).toMatchObject({ type: 'ban', target_kind: 'user', automated: true, facts: null });
    expect(item?.until).toBeTruthy();
  });

  it('nothing is logged but fixed codes: no reference or fact in the api log', async () => {
    const u = await p.newUser();
    await action(u.id);
    const items = await mine(await signIn(u.id));
    const text = JSON.stringify(t.lines());
    expect(text).not.toContain(items[0]?.appeal?.reference as string);
    expect(text).not.toContain('Reclame');
  });
});

// A§18: the authorization table. A member's session is needed and the answer is keyed on it: another member never
// sees these statements. A banned member's session no longer counts (a ban ends it), so 401.
describe('the /me/moderation authorization table', () => {
  it.each([
    ['anonymous', 401],
    ['member (the affected one)', 200],
    ['another member', 200],
    ['banned', 401],
    ['terms not accepted', 200],
    ['moderator', 200],
    ['admin', 200],
    ['public session on the admin host', 401],
    ['admin session of the Access email on the admin host', 200],
  ] as const)('%s → %i', async (actor, status) => {
    const affected = await p.newUser();
    const own = await action(affected.id);
    const role = actor === 'moderator' ? 'moderator' : actor.startsWith('admin') ? 'admin' : 'user';
    const u = actor.startsWith('member') ? affected : await p.newUser({ role });
    let cookie: string | undefined;
    const headers: Record<string, string> = {};
    if (actor !== 'anonymous') {
      const adminHost = actor.includes('Access email');
      cookie = await signIn(u.id, adminHost ? 'admin' : 'public');
      if (actor === 'banned') await q("UPDATE app_user SET status = 'banned' WHERE id = $1", [u.id]);
      if (actor === 'terms not accepted')
        await q("UPDATE app_user SET terms_version = '2000-01-01' WHERE id = $1", [u.id]);
      if (adminHost) {
        const email = (await q<{ email: string }>('SELECT email::text FROM app_user WHERE id = $1', [u.id]))[0]?.email;
        headers['x-test-access'] = email as string;
      }
    }
    const res = await t.req('/me/moderation', {
      peer: fresh(),
      headers,
      ...(cookie === undefined ? {} : { cookie }),
      ...(actor.includes('admin host') || actor.includes('Access email') ? { host: 'admin.mjk.test' } : {}),
    });
    expect(res.status).toBe(status);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    if (status === 200) {
      const items = MeModeration.parse(await res.json()).items;
      expect(items.map((i) => i.id)).toEqual(u.id === affected.id ? [own] : []);
    }
  });
});
