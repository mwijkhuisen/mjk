import { MuseumList } from '@mjk/contracts';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ApiApp, buildApp } from '../../src/api/app.ts';
import { mountMuseumsList } from '../../src/api/routes/museums-list.ts';
import { createDb, type Db } from '../../src/db/kysely.ts';
import { createPool } from '../../src/db/pool.ts';
import { silentLogger } from '../../src/lib/log.ts';
import { createMigratedDb, type TestDb } from '../db.ts';
import { seedCatalogue } from '../seed-catalogue.ts';

// P3f (A§14, owner Q1), criteria 5 and 6: the sort key without a leading article, the default order of a
// catalogue that has no ratings (registered museums first, each group by that key), and the pager's
// position: `offset` and `prev_cursor`, walked forward and back again in all three cursor modes. The scored
// rank order and a recompute between two pages are reviews/ranking.int.test.ts.

type Row = { id: string; name: string; sort_name: string; registered: boolean; province_code: string | null };

let tdb: TestDb;
let api: Db;
let app: ApiApp;
let rows: Row[];

/** Museums renamed to carry an article: the sort key each one must get. */
const RENAMED = [
  { name: 'De Zwaluw Testmuseum', key: 'zwaluw testmuseum' },
  { name: 'Het Aambeeld Testmuseum', key: 'aambeeld testmuseum' },
  { name: "'t Aardig Testhuis", key: 'aardig testhuis' },
  { name: '’T Abrikozen Testhuis', key: 'abrikozen testhuis' },
] as const;

beforeAll(async () => {
  tdb = await createMigratedDb();
  await seedCatalogue(tdb);
  const p = createPool('mjk_api', { DATABASE_URL: tdb.urls.mjk_api }, { max: 4 });
  if (typeof p === 'string') throw new Error(p);
  api = createDb(p);
  // Two registered and two unregistered museums in Noord-Holland get a name with an article.
  const picks = (
    await sql<{ id: string; registered: boolean }>`
      (SELECT id, registered FROM pub_museum WHERE province_code = 'NL-NH' AND registered ORDER BY id LIMIT 2)
      UNION ALL
      (SELECT id, registered FROM pub_museum WHERE province_code = 'NL-NH' AND NOT registered ORDER BY id LIMIT 2)`.execute(
      api,
    )
  ).rows;
  expect(picks.length).toBe(4);
  for (const [i, pick] of picks.entries()) {
    await sql`UPDATE museum SET name = ${RENAMED[i]?.name as string} WHERE id = ${pick.id}::uuid`.execute(api);
  }
  app = buildApp({ db: api, logger: silentLogger, ping: async () => true }, (v1, deps) => mountMuseumsList(v1, deps));
  rows = (await sql<Row>`SELECT id, name, sort_name, registered, province_code FROM pub_museum`.execute(api)).rows;
}, 120_000);

afterAll(async () => {
  await api?.destroy();
  await tdb?.drop();
});

const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const byKey = (a: Row, b: Row) => byCodePoint(a.sort_name, b.sort_name) || byCodePoint(a.id, b.id);

async function page(params: Record<string, string>): Promise<MuseumList> {
  const r = await app.request(`http://localhost/api/v1/museums?${new URLSearchParams(params)}`);
  expect(r.status, JSON.stringify(params)).toBe(200);
  return MuseumList.parse(await r.json());
}

describe('the sort key (mjk_sort_name)', () => {
  it.each([
    ['De Lakenhal', 'lakenhal'],
    ['DE HALLEN Haarlem', 'hallen haarlem'],
    ['Het Scheepvaartmuseum', 'scheepvaartmuseum'],
    ["'t Kiekhuus", 'kiekhuus'],
    ['’t Kiekhuus', 'kiekhuus'],
    ['’T Kiekhuus', 'kiekhuus'],
    ['De  Twee Spaties', 'twee spaties'],
    ['Dekkers Museum', 'dekkers museum'],
    ['Hetty Museum', 'hetty museum'],
    ['Het', 'het'],
    ['De ', 'de '],
    ['Museum De Lakenhal', 'museum de lakenhal'],
    ['De Het Museum', 'het museum'],
    ['Kröller-Müller Museum', 'kroller-muller museum'],
  ])('%s sorts as %s', async (name, key) => {
    const { rows: got } = await sql<{ k: string }>`SELECT public.mjk_sort_name(${name}) AS k`.execute(api);
    expect(got[0]?.k).toBe(key);
  });

  it('is the view column for the renamed museums', () => {
    for (const r of RENAMED) expect(rows.find((x) => x.name === r.name)?.sort_name).toBe(r.key);
  });
});

describe('the default order without ratings (owner Q1)', () => {
  it('lists registered museums first, each group by the sort key, in rank and by default', async () => {
    const nh = rows.filter((r) => r.province_code === 'NL-NH');
    const want = [...nh.filter((r) => r.registered).sort(byKey), ...nh.filter((r) => !r.registered).sort(byKey)];
    for (const params of [{}, { sort: 'rank' }]) {
      const ids: string[] = [];
      let cursor: string | null = null;
      do {
        const p: MuseumList = await page({ province: 'NL-NH', limit: '17', ...params, ...(cursor ? { cursor } : {}) });
        ids.push(...p.items.map((i) => i.id));
        cursor = p.next_cursor;
      } while (cursor !== null);
      expect(ids).toEqual(want.map((r) => r.id));
    }
    // The renamed museums sit where their key puts them, inside their own group.
    const order = want.map((r) => r.name);
    expect(order.indexOf('Het Aambeeld Testmuseum')).toBeLessThan(order.indexOf('De Zwaluw Testmuseum'));
  });

  it('sort=name ignores the registered flag and the article', async () => {
    const first = await page({ sort: 'name', limit: '50' });
    expect(first.items.map((i) => i.id)).toEqual(
      [...rows]
        .sort(byKey)
        .slice(0, 50)
        .map((r) => r.id),
    );
    // A registered and an unregistered renamed museum sort together by their keys, articles ignored.
    const all = [...rows].sort(byKey).map((r) => r.name);
    expect(all.indexOf('Het Aambeeld Testmuseum')).toBeLessThan(all.indexOf("'t Aardig Testhuis"));
    expect(all.indexOf("'t Aardig Testhuis")).toBeLessThan(all.indexOf('’T Abrikozen Testhuis'));
  });
});

describe('the pager: offset and prev_cursor (criterion 5)', () => {
  const modes: [string, Record<string, string>][] = [
    ['name', { sort: 'name', province: 'NL-NH' }],
    ['rank (no ratings: the registered tie-break)', { province: 'NL-NH' }],
    ['search', { q: 'museum', province: 'NL-NH' }],
  ];

  it.each(modes)(
    '%s: walks forward, then back to the same pages, with the position of each',
    async (_m, params) => {
      const limit = 9;
      const forward: MuseumList[] = [];
      let cursor: string | null = null;
      do {
        const p: MuseumList = await page({ ...params, limit: String(limit), ...(cursor ? { cursor } : {}) });
        forward.push(p);
        cursor = p.next_cursor;
      } while (cursor !== null);
      expect(forward.length).toBeGreaterThan(3);
      const total = forward[0]?.total as number;
      for (const [i, p] of forward.entries()) {
        expect(p.offset).toBe(i * limit);
        expect(p.total).toBe(total);
        // Only the second page's previous page is the first, which has no cursor.
        if (i <= 1) expect(p.prev_cursor).toBeNull();
        else expect(p.prev_cursor).not.toBeNull();
      }
      expect((forward.at(-1) as MuseumList).offset + (forward.at(-1) as MuseumList).items.length).toBe(total);
      // Back from the last page: prev_cursor, or no cursor at all once offset says the previous page is the first.
      let at = forward.length - 1;
      let current = forward[at] as MuseumList;
      while (current.offset > 0) {
        const back = await page({
          ...params,
          limit: String(limit),
          ...(current.prev_cursor === null ? {} : { cursor: current.prev_cursor }),
        });
        at--;
        expect(back.items.map((x) => x.id)).toEqual((forward[at] as MuseumList).items.map((x) => x.id));
        expect(back.offset).toBe(at * limit);
        expect(back.next_cursor).toBe((forward[at] as MuseumList).next_cursor);
        current = back;
      }
      expect(at).toBe(0);
    },
    120_000,
  );

  it('the first page and a filter with no match have offset 0 and no previous page', async () => {
    expect(await page({ limit: '5' })).toMatchObject({ offset: 0, prev_cursor: null });
    expect(await page({ q: 'zzzzzzzz' })).toEqual({
      items: [],
      next_cursor: null,
      prev_cursor: null,
      offset: 0,
      total: 0,
    });
  });
});
