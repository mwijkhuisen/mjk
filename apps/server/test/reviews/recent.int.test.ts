import { PublicReview, RecentReviews, ReviewList } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CACHE_PUBLIC } from '../../src/api/cache.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';
import { openMuseum, reviewsApp } from './app.ts';
import { memberWithReview } from './fixtures.ts';

// P3j WP1 (criterion 1): GET /reviews/recent and pub_recent_reviews(). The three newest visible reviews of active,
// unrestricted members on a visible museum, each at least 24 hours past its writing or last edit (owner Q1, Q2b),
// the same bytes from the api and from the ssr's in-process app. This file owns its database, so "the newest three"
// counts only its own rows; the cases run in order and build on each other.

let p: PassportDb;
let t: ReturnType<typeof reviewsApp>;
beforeAll(async () => {
  p = await openPassportDb();
  t = reviewsApp(p);
}, 120_000);
afterAll(async () => {
  await p?.close();
});

let nth = 0;
const museum = () => openMuseum(p, 500 + nth++);
const age = (reviewId: string, hours = 25) =>
  p.owner.query(`UPDATE review SET created_at = now() - make_interval(hours => $2) WHERE id = $1`, [reviewId, hours]);
/** An active member's review on a fresh museum, aged past the 24 hours. */
const eligible = async () => {
  const m = await museum();
  const r = await memberWithReview(p, m.id, { on: '2026-04-02', body: `Review ${nth}.` });
  await age(r.reviewId);
  return { ...r, museum: m };
};
const recentIds = async () => {
  const res = await t.call('/reviews/recent');
  expect(res.status).toBe(200);
  return RecentReviews.parse(await res.json()).items.map((r) => r.id);
};

let baseline: string;

describe('pub_recent_reviews', () => {
  it('waits 24 hours: a new review is absent, the same review a day later is there', async () => {
    const m = await museum();
    const r = await memberWithReview(p, m.id, { on: '2026-03-01' });
    expect(await recentIds()).toEqual([]);
    await age(r.reviewId, 23);
    expect(await recentIds()).toEqual([]);
    await age(r.reviewId, 25);
    expect(await recentIds()).toEqual([r.reviewId]);
    baseline = r.reviewId;
  });

  it('leaves out a removed review, a hidden museum and a banned, deleted, restricted or former author', async () => {
    const removed = await eligible();
    await p.owner.query(`UPDATE review SET state = 'removed' WHERE id = $1`, [removed.reviewId]);

    const hidden = await eligible();
    await p.owner.query('UPDATE museum SET hidden = true WHERE id = $1', [hidden.museum.id]);

    const banned = await eligible();
    await p.owner.query(`UPDATE app_user SET status = 'banned' WHERE id = $1`, [banned.userId]);

    const deleted = await eligible();
    await p.owner.query(
      `UPDATE app_user SET status = 'deleted', deletion_choice = 'keep', deleted_at = now() WHERE id = $1`,
      [deleted.userId],
    );

    const restricted = await eligible();
    await p.owner.query('UPDATE app_user SET profile_restricted_at = now() WHERE id = $1', [restricted.userId]);

    const former = await eligible();
    await p.owner.query(
      `UPDATE review SET user_id = NULL, visit_id = NULL, former_member = true, former_visited_on = '2026-02-03'
        WHERE id = $1`,
      [former.reviewId],
    );

    expect(await recentIds()).toEqual([baseline]);
    // pub_reviews_of_museum still shows the restricted and the former member's reviews (a strict subset here).
    for (const r of [restricted, former]) {
      const list = ReviewList.parse(await (await t.call(`/museums/${r.museum.slug}/reviews`)).json());
      expect(list.items.map((i) => i.id)).toEqual([r.reviewId]);
    }
  });

  it('gives the newest three, newest first, each as pub_reviews_of_museum shows it', async () => {
    const five = [];
    for (let i = 0; i < 5; i++) five.push(await eligible());
    const ids = await recentIds();
    expect(ids).toEqual(
      five
        .slice(2)
        .reverse()
        .map((r) => r.reviewId),
    );
    const items = RecentReviews.parse(await (await t.call('/reviews/recent')).json()).items;
    for (const item of items) {
      expect(item.author).toMatchObject({ active: true, former_member: false });
      expect(item.author.handle).not.toBeNull();
      expect(item.photos).toEqual([]);
      const list = ReviewList.parse(await (await t.call(`/museums/${item.museum.slug}/reviews`)).json());
      expect(list.items.find((r) => r.id === item.id)).toEqual(item);
    }
  });

  it('counts the 24 hours from the last edit: edited an hour ago it is absent, 25 hours ago it is back', async () => {
    const before = await recentIds();
    const r = await eligible();
    await age(r.reviewId, 30);
    const edited = (hours: number) =>
      p.owner.query(`UPDATE review SET edited_at = now() - make_interval(hours => $2) WHERE id = $1`, [
        r.reviewId,
        hours,
      ]);
    await edited(1);
    expect(await recentIds()).toEqual(before);
    await edited(25);
    expect(await recentIds()).toEqual([r.reviewId, ...before.slice(0, 2)]);
  });
});

describe('GET /reviews/recent', () => {
  it('answers the same bytes as api and as ssr, public for 60 s at the edge', async () => {
    const [a, s] = [await t.call('/reviews/recent'), await t.ssrGet('/reviews/recent')];
    expect(a.status).toBe(200);
    expect(s.status).toBe(200);
    expect(a.headers.get('cache-control')).toBe(CACHE_PUBLIC);
    expect(s.headers.get('cache-control')).toBe(CACHE_PUBLIC);
    const text = await a.text();
    expect(await s.text()).toBe(text);
    expect(RecentReviews.parse(JSON.parse(text)).items).toHaveLength(3);
  });

  it('takes no query parameter, and /reviews/:id still answers one review', async () => {
    expect((await t.call('/reviews/recent?limit=3')).status).toBe(400);
    expect((await t.ssrGet('/reviews/recent?limit=50')).status).toBe(400);
    const res = await t.call(`/reviews/${baseline}`);
    expect(res.status).toBe(200);
    expect(PublicReview.parse(await res.json()).id).toBe(baseline);
  });
});

describe('the function itself', () => {
  it('is EXPLAIN (ANALYZE) as mjk_ssr a bare function scan', async () => {
    const { rows } = await p.pools.ssr.query('EXPLAIN (ANALYZE) SELECT * FROM pub_recent_reviews()');
    const plan = rows.map((r) => r['QUERY PLAN'] as string).join('\n');
    expect(plan).toMatch(/^Function Scan on pub_recent_reviews/);
    expect(plan).not.toContain('Rows Removed');
    expect(plan.replaceAll('pub_recent_reviews', '')).not.toMatch(/review|app_user|visit|museum/);
  });

  it('is SECURITY DEFINER and STABLE with a pinned search_path, callable by mjk_api and mjk_ssr only', async () => {
    const fn = await p.owner.query<{ prosecdef: boolean; provolatile: string; proconfig: string[] }>(
      `SELECT prosecdef, provolatile, proconfig FROM pg_proc WHERE oid = 'public.pub_recent_reviews()'::regprocedure`,
    );
    expect(fn.rows[0]).toEqual({
      prosecdef: true,
      provolatile: 's',
      proconfig: ['search_path=pg_catalog, pg_temp'],
    });
    const may = await p.owner.query<{ rolname: string; may: boolean }>(
      `SELECT rolname, has_function_privilege(rolname, 'public.pub_recent_reviews()', 'EXECUTE') AS may
         FROM pg_roles WHERE rolname IN ('mjk_api', 'mjk_ssr', 'mjk_worker', 'mjk_backup') ORDER BY rolname`,
    );
    expect(may.rows).toEqual([
      { rolname: 'mjk_api', may: true },
      { rolname: 'mjk_backup', may: false },
      { rolname: 'mjk_ssr', may: true },
      { rolname: 'mjk_worker', may: false },
    ]);
  });
});
