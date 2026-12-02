import { SettingsPatch, UserProfile } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { monthsBefore, todayAmsterdam } from '../../src/admin/dates.ts';
import { buildApp, type Mount, mountCatalogue } from '../../src/api/app.ts';
import { mountMe } from '../../src/api/routes/me.ts';
import { mountUsers } from '../../src/api/routes/users.ts';
import { createDb } from '../../src/db/kysely.ts';
import { silentLogger } from '../../src/lib/log.ts';
import { CARD_PRICE_CENTS, type CardType } from '../../src/passport/card-price.ts';
import { memberSavings } from '../../src/passport/savings.ts';
import { createSsrApp } from '../../src/ssr/app.ts';
import { loadBundle } from '../../src/ssr/bundle.ts';
import { inProcessApi } from '../../src/ssr/server.ts';
import { meApp } from '../api/me-app.ts';
import { openPassportDb, type PassportDb } from './fixtures.ts';

// P3h (issue #68, criteria 2 and 3): the opt-in public net saving. The flag is the column app_user.savings_public
// (off by default); the figure comes only from pub_savings_of, a SECURITY DEFINER function with savingsOf's rules
// that answers a year only when its net is above zero (owner Q1). Every public read is made as mjk_api and as
// mjk_ssr; the parity cases compare the function with the TypeScript savingsOf on the same rows.

let p: PassportDb;
let owner: ReturnType<typeof meApp>;
let apiUsers: ReturnType<typeof buildApp>;
let ssrUsers: ReturnType<typeof buildApp>;
let ssr: ReturnType<typeof createSsrApp>;

const mountOwner: Mount = (v1, d) => {
  mountMe(v1, d);
  mountUsers(v1, d);
};

beforeAll(async () => {
  p = await openPassportDb();
  owner = meApp(p, mountOwner);
  apiUsers = buildApp({ db: p.db, logger: silentLogger, ping: async () => true }, mountUsers);
  const ssrDb = createDb(p.pools.ssr);
  ssrUsers = buildApp({ db: ssrDb, logger: silentLogger, ping: async () => true }, mountCatalogue);
  const bundle = await loadBundle();
  if (typeof bundle === 'string') throw new Error(`the web build is ${bundle}`);
  ssr = createSsrApp({
    bundle,
    fetchApi: inProcessApi(ssrDb, silentLogger),
    db: ssrDb,
    config: { brand: 'Musea Test', domain: 'mjk.test', controller: 'Test Beheerder', contactEmail: 'info@mjk.test' },
    logger: silentLogger,
  });
}, 120_000);
afterAll(async () => {
  await p?.close();
});

const TODAY = todayAmsterdam();
/** A price verified a month ago, at noon in Amsterdam: fresh. */
const FRESH = `${monthsBefore(TODAY, 1)}T10:00:00Z`;
/** The oldest Amsterdam date a price may be verified on and still count (Q8: 18 months, month ends clamped). */
const EDGE = monthsBefore(TODAY, 18);
const dayBefore = (date: string): string => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
};

type Curated = Partial<{
  status: string;
  since: string | null;
  until: string | null;
  cents: number | null;
  verified: string | null;
}>;
const curate = (id: string, c: Curated) =>
  p.owner.query(
    `UPDATE museum SET museumkaart_status = $2, mk_since = $3, mk_until = $4, admission_adult_cents = $5,
       price_verified_at = $6 WHERE id = $1`,
    [id, c.status ?? 'participating', c.since ?? null, c.until ?? null, c.cents ?? null, c.verified ?? null],
  );
/** A fresh museum per call: tests never share a curated museum. */
let next = 100;
const museum = async (c: Curated) => {
  const m = await p.visible(next);
  next += 1;
  await curate(m.id, c);
  return m.id;
};
/** The switch, with a public visit log: pub_savings_of answers only while both are on (the review's S-M1). */
const setFlag = (userId: string, on: boolean) =>
  p.owner.query(
    `UPDATE app_user SET savings_public = $2, settings = settings || '{"visits_visibility": "public"}'::jsonb
      WHERE id = $1`,
    [userId, on],
  );
/** pub_savings_of as both logins: they must agree. */
async function pub(handle: string): Promise<unknown[]> {
  const [a, s] = [
    (await p.pools.api.query('SELECT * FROM pub_savings_of($1)', [handle])).rows,
    (await p.pools.ssr.query('SELECT * FROM pub_savings_of($1)', [handle])).rows,
  ];
  expect(s, handle).toEqual(a);
  return a;
}
/** What savingsOf gives for the same member, cut to the public shape: the positive years. */
const tsPublic = async (userId: string, card: CardType) =>
  (await memberSavings(p.db, userId, card, TODAY))
    .filter((y) => y.net_cents !== null && y.net_cents > 0)
    .map((y) => ({ year: y.year, net_cents: y.net_cents }));
/** GET /users/:handle as both logins (same status and body), parsed. */
async function profile(handle: string): Promise<{ text: string; body: UserProfile }> {
  const get = async (app: ReturnType<typeof buildApp>) => {
    const r = await app.request(`http://localhost/api/v1/users/${handle}`);
    return { status: r.status, text: await r.text() };
  };
  const [a, s] = [await get(apiUsers), await get(ssrUsers)];
  expect(s, handle).toEqual(a);
  expect(a.status, handle).toBe(200);
  return { text: a.text, body: UserProfile.parse(JSON.parse(a.text)) };
}
/** The server-rendered profile page and its mjk-state entry for the member. */
async function page(handle: string): Promise<{ html: string; state: Record<string, unknown> }> {
  const r = await ssr.request(`http://mjk.test/u/${handle}`);
  expect(r.status, handle).toBe(200);
  const html = await r.text();
  const m = /<script type="application\/json" id="mjk-state">(.*?)<\/script>/s.exec(html);
  const all = JSON.parse((m?.[1] as string) ?? '{}') as Record<string, Record<string, unknown>>;
  const entry = Object.values(all).find((v) => v !== null && typeof v === 'object' && v.handle === handle);
  if (entry === undefined) throw new Error(`no profile state for ${handle}`);
  return { html, state: entry };
}

describe('the column (criterion 2)', () => {
  it('is NOT NULL DEFAULT false, and a member made without naming it is off', async () => {
    const { rows } = await p.owner.query<{ column_default: string; is_nullable: string; data_type: string }>(
      `SELECT column_default, is_nullable, data_type FROM information_schema.columns
        WHERE table_name = 'app_user' AND column_name = 'savings_public'`,
    );
    expect(rows).toEqual([{ column_default: 'false', is_nullable: 'NO', data_type: 'boolean' }]);
    const u = await p.newMember();
    const { rows: got } = await p.owner.query('SELECT savings_public FROM app_user WHERE id = $1', [u.id]);
    expect(got).toEqual([{ savings_public: false }]);
  });
});

describe('mjk_card_price_cents', () => {
  it('is CARD_PRICE_CENTS for every listed year and both card types, and null otherwise', async () => {
    const price = async (year: number, card: string) =>
      (await p.owner.query<{ c: number | null }>('SELECT mjk_card_price_cents($1, $2) AS c', [year, card])).rows[0]?.c;
    const years = Object.keys(CARD_PRICE_CENTS).map(Number);
    expect(years.length).toBeGreaterThan(0);
    for (const year of years)
      for (const card of ['adult', 'under_19'] as const)
        expect(await price(year, card), `${year} ${card}`).toBe(CARD_PRICE_CENTS[year]?.[card]);
    for (const year of [Math.min(...years) - 1, Math.max(...years) + 1, 1900])
      for (const card of ['adult', 'under_19']) expect(await price(year, card), `${year} ${card}`).toBeNull();
    expect(await price(years[0] as number, 'child')).toBeNull();
  });

  it('may be called by no login: only pub_savings_of, its owner, uses it', async () => {
    for (const login of ['mjk_api', 'mjk_ssr', 'mjk_worker', 'mjk_backup']) {
      const { rows } = await p.owner.query<{ has: boolean }>(
        "SELECT has_function_privilege($1, 'public.mjk_card_price_cents(integer, text)', 'EXECUTE') AS has",
        [login],
      );
      expect(rows[0]?.has, login).toBe(false);
    }
  });
});

describe('pub_savings_of (owner Q1)', () => {
  it('answers a year only when its net is above zero: −1, 0 and +1', async () => {
    const card = CARD_PRICE_CENTS[2026]?.adult as number;
    for (const [delta, want] of [
      [-1, []],
      [0, []],
      [1, [{ year: 2026, net_cents: 1 }]],
    ] as const) {
      const u = await p.newMember();
      await setFlag(u.id, true);
      await p.addVisit(u.id, await museum({ cents: card + delta, verified: FRESH }), {
        on: '2026-05-01',
        ageHours: 48,
      });
      expect(await pub(u.handle), `net ${delta}`).toEqual(want);
    }
  });

  it('answers nothing while the switch is off, and nothing for a restricted, banned, deleted or unknown member', async () => {
    const m = await museum({ cents: 9000, verified: FRESH });
    const on = await p.newMember();
    const off = await p.newMember();
    const restricted = await p.newMember();
    const banned = await p.newMember({ status: 'banned' });
    const deleted = await p.newMember({ status: 'deleted' });
    for (const u of [on, off, restricted, banned, deleted]) {
      await p.addVisit(u.id, m, { on: '2026-05-01', ageHours: 48 });
      if (u !== off) await setFlag(u.id, true);
    }
    await p.owner.query('UPDATE app_user SET profile_restricted_at = now() WHERE id = $1', [restricted.id]);
    expect(await pub(on.handle)).toEqual([{ year: 2026, net_cents: 1500 }]);
    for (const u of [off, restricted, banned, deleted]) expect(await pub(u.handle), u.handle).toEqual([]);
    expect(await pub('nobody_here')).toEqual([]);
  });

  it('answers nothing while the visit log is private, the switch on: no function row, no key, no state', async () => {
    const u = await p.newMember();
    await setFlag(u.id, true);
    await p.addVisit(u.id, await museum({ cents: 9000, verified: FRESH }), { on: '2026-05-01', ageHours: 48 });
    expect(await pub(u.handle)).toEqual([{ year: 2026, net_cents: 1500 }]);
    await p.owner.query(
      `UPDATE app_user SET settings = settings || '{"visits_visibility": "private"}'::jsonb WHERE id = $1`,
      [u.id],
    );
    expect((await p.owner.query('SELECT savings_public FROM app_user WHERE id = $1', [u.id])).rows).toEqual([
      { savings_public: true },
    ]);
    expect(await pub(u.handle)).toEqual([]);
    const got = await profile(u.handle);
    expect('savings' in got.body).toBe(false);
    expect(got.text).not.toContain('savings');
    const shown = await page(u.handle);
    expect('savings' in shown.state).toBe(false);
  });

  it('counts a visit only 24 hours after it was logged (P2c), and a visible museum only', async () => {
    const u = await p.newMember();
    await setFlag(u.id, true);
    await p.addVisit(u.id, await museum({ cents: 8000, verified: FRESH }), { on: '2026-05-01', ageHours: 48 });
    expect(await pub(u.handle)).toEqual([{ year: 2026, net_cents: 500 }]);
    const fresh = await p.addVisit(u.id, await museum({ cents: 1200, verified: FRESH }), { on: '2026-06-01' });
    expect(await pub(u.handle)).toEqual([{ year: 2026, net_cents: 500 }]);
    await p.owner.query("UPDATE visit SET created_at = now() - interval '25 hours' WHERE id = $1", [fresh]);
    expect(await pub(u.handle)).toEqual([{ year: 2026, net_cents: 1700 }]);
    const hidden = await p.hidden();
    await curate(hidden.id, { cents: 5000, verified: FRESH });
    await p.addVisit(u.id, hidden.id, { on: '2026-07-01', ageHours: 48 });
    expect(await pub(u.handle)).toEqual([{ year: 2026, net_cents: 1700 }]);
  });

  it('is EXPLAIN (ANALYZE) as mjk_ssr a bare function scan, whatever the member', async () => {
    const on = await p.newMember();
    await setFlag(on.id, true);
    await p.addVisit(on.id, await museum({ cents: 9000, verified: FRESH }), { on: '2026-05-01', ageHours: 48 });
    const off = await p.newMember();
    await p.addVisit(off.id, await museum({ cents: 9000, verified: FRESH }), { on: '2026-05-01', ageHours: 48 });
    for (const handle of [on.handle, off.handle, 'nobody_here']) {
      const { rows } = await p.pools.ssr.query('EXPLAIN (ANALYZE) SELECT * FROM pub_savings_of($1)', [handle]);
      const plan = rows.map((r) => r['QUERY PLAN'] as string).join('\n');
      expect(plan, handle).toMatch(/^Function Scan on pub_savings_of/);
      expect(plan, handle).not.toContain('Rows Removed');
      expect(plan, handle).not.toMatch(/app_user|visit|museum/);
    }
  });
});

describe('parity with savingsOf (the named cases)', () => {
  it('gives the positive years of savingsOf for an adult and an under-19 card', async () => {
    const adult = await p.newMember();
    const young = await p.newMember({ settings: { card_type: 'under_19' } });
    const only = await p.newMember();
    const cases: Array<[string, Curated, string[]]> = [
      ['unknown status, a price: never counted', { status: 'unknown', cents: 5000, verified: FRESH }, ['2026-03-10']],
      [
        'left inside its dates',
        { status: 'left', since: '2020-01-01', until: '2026-06-30', cents: 1500, verified: FRESH },
        ['2026-05-01'],
      ],
      [
        'left after its end',
        { status: 'left', since: '2020-01-01', until: '2026-02-01', cents: 4000, verified: FRESH },
        ['2026-05-01'],
      ],
      [
        'left, a null start',
        { status: 'left', since: null, until: '2026-12-31', cents: 1500, verified: FRESH },
        ['2026-04-01'],
      ],
      ['participating before its start', { since: '2026-09-01', cents: 4000, verified: FRESH }, ['2026-08-01']],
      ['a null price', { cents: null, verified: FRESH }, ['2026-05-02']],
      ['a price never verified', { cents: 4000, verified: null }, ['2026-05-03']],
      ['verified exactly 18 months ago', { cents: 2000, verified: `${EDGE}T10:00:00Z` }, ['2026-05-04']],
      ['verified a day before that', { cents: 4000, verified: `${dayBefore(EDGE)}T10:00:00Z` }, ['2026-05-05']],
      [
        'verified at 23:30 UTC the day before: the edge date in Amsterdam',
        { cents: 2000, verified: `${dayBefore(EDGE)}T23:30:00Z` },
        ['2026-05-06'],
      ],
      ['two dated visits to one museum', { cents: 1000, verified: FRESH }, ['2026-02-01', '2026-03-01']],
      ['a 2025 visit: no card price', { cents: 9000, verified: FRESH }, ['2025-06-01']],
      ['the bulk of the year', { cents: 3000, verified: FRESH }, ['2026-01-15']],
    ];
    for (const [, c, dates] of cases) {
      const id = await museum(c);
      for (const on of dates) for (const u of [adult, young]) await p.addVisit(u.id, id, { on, ageHours: 48 });
    }
    // an undated visit never counts
    const undated = await museum({ cents: 9000, verified: FRESH });
    for (const u of [adult, young]) await p.addVisit(u.id, undated, { on: null, ageHours: 48 });
    // a year with only an unknown-status visit has a negative net: not public
    await p.addVisit(only.id, await museum({ status: 'unknown', cents: 9000, verified: FRESH }), {
      on: '2026-03-10',
      ageHours: 48,
    });
    for (const u of [adult, young, only]) await setFlag(u.id, true);

    // counted: 1500 + 1500 + 2000 + 2000 + 2 × 1000 + 3000 = 12000
    expect(await pub(adult.handle)).toEqual([{ year: 2026, net_cents: 12000 - 7500 }]);
    expect(await pub(young.handle)).toEqual([{ year: 2026, net_cents: 12000 - 3900 }]);
    expect(await pub(only.handle)).toEqual([]);
    expect(await pub(adult.handle)).toEqual(await tsPublic(adult.id, 'adult'));
    expect(await pub(young.handle)).toEqual(await tsPublic(young.id, 'under_19'));
    expect(await pub(only.handle)).toEqual(await tsPublic(only.id, 'adult'));
    // savingsOf itself has the 2025 year (no card price) and the negative one: the function leaves both out
    expect((await memberSavings(p.db, adult.id, 'adult', TODAY)).map((y) => y.year)).toEqual([2026, 2025]);
    expect((await memberSavings(p.db, only.id, 'adult', TODAY))[0]?.net_cents).toBe(-7500);
  });

  it('clamps a month end the same way: 2027-08-31 minus 18 months is 2026-02-28 in SQL and in Temporal', async () => {
    const { rows } = await p.owner.query<{ d: string }>(
      "SELECT to_char(('2027-08-31'::date - interval '18 months')::date, 'YYYY-MM-DD') AS d",
    );
    expect(rows[0]?.d).toBe('2026-02-28');
    expect(monthsBefore('2027-08-31', 18)).toBe('2026-02-28');
  });
});

describe('GET /users/:handle, the page and PATCH /me (criterion 2)', () => {
  it('has no savings key while the switch is off, only {year, net_cents} when on, and none again when off', async () => {
    const u = await p.newMember({ settings: { visits_visibility: 'public', card_type: 'under_19' } });
    await p.addVisit(u.id, await museum({ cents: 6400, verified: FRESH }), { on: '2026-05-01', ageHours: 48 });
    const token = await owner.signIn(u.id);
    const patch = async (settings: Record<string, unknown>) => {
      const r = await owner.call('/me', { method: 'PATCH', token, body: { settings } });
      expect(r.status).toBe(200);
      return ((await r.json()) as { user: { settings: Record<string, unknown> } }).user.settings;
    };
    const stored = async () =>
      (
        await p.owner.query<{ settings: Record<string, unknown>; savings_public: boolean }>(
          'SELECT settings, savings_public FROM app_user WHERE id = $1',
          [u.id],
        )
      ).rows[0];

    // off (the default)
    let got = await profile(u.handle);
    expect(got.text).not.toContain('savings');
    expect('savings' in got.body).toBe(false);
    let shown = await page(u.handle);
    expect('savings' in shown.state).toBe(false);

    // on through PATCH /me: the column, never the jsonb
    expect((await patch({ savings_public: true })).savings_public).toBe(true);
    let row = await stored();
    expect(row?.savings_public).toBe(true);
    expect(row?.settings).not.toHaveProperty('savings_public');
    // P3g's image parses the stored object strictly: it must still parse without the new key
    expect(SettingsPatch.omit({ savings_public: true }).safeParse(row?.settings).success).toBe(true);
    got = await profile(u.handle);
    expect(got.body.savings).toEqual([{ year: 2026, net_cents: 6400 - 3900 }]);
    expect(JSON.parse(got.text).savings).toEqual([{ year: 2026, net_cents: 2500 }]);
    expect(got.text).not.toMatch(/6400|3900|card_price|saved_cents|under_19/);
    shown = await page(u.handle);
    expect(shown.state.savings).toEqual([{ year: 2026, net_cents: 2500 }]);
    expect(shown.html).not.toMatch(/6400|3900|under_19/);

    // another setting leaves the switch as it was
    expect((await patch({ wishlist_visibility: 'public' })).savings_public).toBe(true);
    expect((await stored())?.savings_public).toBe(true);
    const me = await owner.call('/me', { token });
    expect(
      ((await me.json()) as { user: { settings: { savings_public: boolean } } }).user.settings.savings_public,
    ).toBe(true);

    // off again: the key is gone
    expect((await patch({ savings_public: false })).savings_public).toBe(false);
    row = await stored();
    expect(row?.savings_public).toBe(false);
    expect(row?.settings).not.toHaveProperty('savings_public');
    got = await profile(u.handle);
    expect('savings' in got.body).toBe(false);
    shown = await page(u.handle);
    expect('savings' in shown.state).toBe(false);
  });

  it('answers savings: [] (the key, no year) for a member who is on with no positive year', async () => {
    const u = await p.newMember();
    await setFlag(u.id, true);
    expect((await profile(u.handle)).body.savings).toEqual([]);
  });
});
