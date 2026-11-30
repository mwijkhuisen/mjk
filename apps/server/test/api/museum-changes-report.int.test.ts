import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mountMuseumReports } from '../../src/api/routes/museum-reports.ts';
import { banUser } from '../../src/auth/ban.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';
import { meApp } from './me-app.ts';

// P3c WP 3.2 (K4, owner Q7): POST /museums/:slug/changes. A member reports one field as a structured value; the
// one thing written is a pending `museum_change` of origin `report` (plus the bucket hit and one content_ip_log
// row). The museum row never changes, and no log line holds the note or the value.

let p: PassportDb;
let t: ReturnType<typeof meApp>;
beforeAll(async () => {
  p = await openPassportDb();
  t = meApp(p, mountMuseumReports);
}, 180_000);
afterAll(async () => {
  await p?.close();
});

type Change = {
  field: string;
  old: unknown;
  new: unknown;
  origin: string;
  state: string;
  reporter_id: string;
  note: string | null;
  museum_id: string;
};
const changesOf = async (museumId: string) =>
  (
    await p.admin.query<Change>(
      'SELECT field, old, new, origin, state, reporter_id, note, museum_id FROM museum_change WHERE museum_id = $1',
      [museumId],
    )
  ).rows;
const museumRow = async (id: string) =>
  (await p.admin.query('SELECT to_jsonb(m) AS j FROM museum m WHERE id = $1', [id])).rows[0]?.j;
const dayOffset = async (days: number) =>
  (
    await p.admin.query<{ d: string }>("SELECT ((now() AT TIME ZONE 'Europe/Amsterdam')::date + $1::int)::text AS d", [
      days,
    ])
  ).rows[0]?.d as string;

let nth = 300;
/** A fresh museum and a member who may post. */
async function scene() {
  const museum = await p.visible(nth++);
  const u = await p.newMember();
  return { museum, u, token: await t.signIn(u.id) };
}
const post = (slug: string, token: string | undefined, body: unknown, host?: string) =>
  t.call(`/museums/${slug}/changes`, { body, ...(token === undefined ? {} : { token }), ...(host ? { host } : {}) });

describe('the six fields', () => {
  const accepted: [string, unknown, unknown][] = [
    ['museumkaart_status', 'participating', 'participating'],
    ['museumkaart_status', 'left', 'left'],
    ['admission_adult_cents', 0, 0],
    ['admission_adult_cents', 20000, 20000],
    ['photo_policy', 'no_flash', 'no_flash'],
    ['website', 'https://example.org/bezoek', 'https://example.org/bezoek'],
    // Stored as the parsed URL's href (S-L2).
    ['website', 'HTTPS://Example.ORG', 'https://example.org/'],
    ['temp_closed', true, true],
    ['temp_closed', false, false],
  ];
  it.each(accepted)('accepts %s = %j: one pending report, the museum unchanged', async (field, value, stored) => {
    const s = await scene();
    const before = await museumRow(s.museum.id);
    const r = await post(s.museum.slug, s.token, { field, value, note: 'Staat op de website.\nOok bij de kassa.' });
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({});
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const rows = await changesOf(s.museum.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      field,
      new: stored,
      origin: 'report',
      state: 'pending',
      reporter_id: s.u.id,
      note: 'Staat op de website.\nOok bij de kassa.',
    });
    expect(rows[0]?.old).toEqual((before as Record<string, unknown>)[field] ?? null);
    expect(await museumRow(s.museum.id)).toEqual(before);
    const ip = await p.admin.query('SELECT host(ip) AS ip FROM content_ip_log WHERE user_id = $1', [s.u.id]);
    expect(ip.rows).toEqual([{ ip: '203.0.113.7' }]);
  });

  it('accepts closed_on today and in the past, a report with no note stores a null note', async () => {
    const a = await scene();
    expect((await post(a.museum.slug, a.token, { field: 'closed_on', value: await dayOffset(0) })).status).toBe(202);
    expect((await changesOf(a.museum.id))[0]?.note).toBeNull();
    const b = await scene();
    expect((await post(b.museum.slug, b.token, { field: 'closed_on', value: '1999-12-31' })).status).toBe(202);
  });

  const refused: [string, unknown, string[]][] = [
    ['museumkaart_status', 'unknown', ['value']],
    ['museumkaart_status', true, ['value']],
    ['admission_adult_cents', -1, ['value']],
    ['admission_adult_cents', 20001, ['value']],
    ['admission_adult_cents', 12.5, ['value']],
    ['admission_adult_cents', '1250', ['value']],
    ['photo_policy', 'sometimes', ['value']],
    ['website', 'http://example.org', ['value']],
    ['website', 'https://exam ple.org', ['value']],
    ['website', `https://example.org/${'a'.repeat(2048)}`, ['value']],
    ['website', 'https://a@evil.example/', ['value']],
    ['website', 'https://', ['value']],
    ['closed_on', '2020-02-30', ['value']],
    ['closed_on', '31-12-1999', ['value']],
    // A year PostgreSQL cannot take: refused before any SQL, so no failed cast logs the value.
    ['closed_on', '0000-01-01', ['value']],
    ['closed_on', '1799-12-31', ['value']],
    ['temp_closed', 'yes', ['value']],
    ['temp_closed', 1, ['value']],
    ['hidden', true, ['field']],
    ['name', 'Een andere naam', ['field']],
  ];
  it.each(refused)('refuses %s = %j with 422 and writes nothing', async (field, value, fields) => {
    const s = await scene();
    const r = await post(s.museum.slug, s.token, { field, value });
    expect(r.status).toBe(422);
    expect(await r.json()).toEqual({ error: 'invalid', fields });
    expect(await changesOf(s.museum.id)).toEqual([]);
  });

  it('refuses a closed_on after today with 422 ["value"], even tomorrow', async () => {
    const s = await scene();
    for (const d of [await dayOffset(1), await dayOffset(400)]) {
      const r = await post(s.museum.slug, s.token, { field: 'closed_on', value: d });
      expect(r.status).toBe(422);
      expect(await r.json()).toEqual({ error: 'invalid', fields: ['value'] });
    }
    expect(await changesOf(s.museum.id)).toEqual([]);
  });

  it('refuses a bad note, an unknown key and a missing value', async () => {
    const s = await scene();
    const bad = [
      { field: 'temp_closed', value: true, note: '' },
      { field: 'temp_closed', value: true, note: 'x'.repeat(501) },
      { field: 'temp_closed', value: true, note: 'a\u0000b' },
      { field: 'temp_closed', value: true, note: 'a‮b' },
      { field: 'temp_closed', value: true, extra: 1 },
      { field: 'temp_closed' },
      {},
    ];
    for (const body of bad) expect((await post(s.museum.slug, s.token, body)).status).toBe(422);
    expect(
      (await post(s.museum.slug, s.token, { field: 'temp_closed', value: true, note: 'x'.repeat(500) })).status,
    ).toBe(202);
    expect(await changesOf(s.museum.id)).toHaveLength(1);
  });
});

describe('authorization', () => {
  const body = { field: 'temp_closed', value: true };

  it('anonymous 401, the other host class 401, banned 401, terms not accepted 403, the admin host 404', async () => {
    const s = await scene();
    const anon = await post(s.museum.slug, undefined, body);
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ error: 'unauthorized' });
    expect((await post(s.museum.slug, await t.signIn(s.u.id, 'admin'), body)).status).toBe(401);

    const banned = await scene();
    await p.admin.query("UPDATE app_user SET status = 'banned' WHERE id = $1", [banned.u.id]);
    expect((await post(banned.museum.slug, banned.token, body)).status).toBe(401);
    const viaBan = await scene();
    expect(await banUser(p.db, { userId: viaBan.u.id, until: null, reason: 'test' })).toBe(true);
    expect((await post(viaBan.museum.slug, viaBan.token, body)).status).toBe(401);

    const terms = await scene();
    await p.admin.query("UPDATE app_user SET terms_version = '2020-01-01' WHERE id = $1", [terms.u.id]);
    const r403 = await post(terms.museum.slug, terms.token, body);
    expect(r403.status).toBe(403);
    expect(await r403.json()).toEqual({ error: 'terms_required' });

    const onAdmin = await post(s.museum.slug, s.token, body, 'admin.mjk.test');
    expect(onAdmin.status).toBe(404);
    expect(await onAdmin.json()).toEqual({ error: 'not_found' });
    const adminSession = await post(s.museum.slug, await t.signIn(s.u.id, 'admin'), body, 'admin.mjk.test');
    expect(adminSession.status).toBe(404);

    for (const x of [s, banned, viaBan, terms]) expect(await changesOf(x.museum.id)).toEqual([]);
    const ok = await post(s.museum.slug, s.token, body);
    expect(ok.status).toBe(202);
  });

  it('a hidden museum, an unknown slug and a bad slug are refused, nothing written', async () => {
    const u = await p.newMember();
    const token = await t.signIn(u.id);
    const hidden = await p.hidden();
    expect((await post(hidden.slug, token, body)).status).toBe(404);
    expect((await post('bestaat-niet-zeker', token, body)).status).toBe(404);
    expect((await post('Geen_Slug', token, body)).status).toBe(400);
    expect(await changesOf(hidden.id)).toEqual([]);
    expect((await p.admin.query('SELECT 1 FROM content_ip_log WHERE user_id = $1', [u.id])).rowCount).toBe(0);
  });

  it('a get is not a route, and a body that is no JSON object is 400', async () => {
    const s = await scene();
    expect((await t.call(`/museums/${s.museum.slug}/changes`, { method: 'GET', token: s.token })).status).not.toBe(202);
    expect((await post(s.museum.slug, s.token, [body])).status).toBe(400);
    expect((await t.call(`/museums/${s.museum.slug}/changes`, { token: s.token, raw: '{nope' })).status).toBe(400);
  });
});

describe('limits and states', () => {
  it('a second pending report for the same museum and field is a 409 and counts for nothing', async () => {
    const s = await scene();
    expect((await post(s.museum.slug, s.token, { field: 'photo_policy', value: 'allowed' })).status).toBe(202);
    const other = await p.newMember();
    const r = await post(s.museum.slug, await t.signIn(other.id), { field: 'photo_policy', value: 'forbidden' });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'conflict' });
    // another field of the same museum is a separate report
    expect((await post(s.museum.slug, s.token, { field: 'website', value: 'https://example.org' })).status).toBe(202);
    expect(await changesOf(s.museum.id)).toHaveLength(2);
    expect((await p.admin.query('SELECT 1 FROM content_ip_log WHERE user_id = $1', [other.id])).rowCount).toBe(0);
    // a decided report no longer blocks a new one
    await p.admin.query("UPDATE museum_change SET state = 'rejected' WHERE museum_id = $1 AND field = 'photo_policy'", [
      s.museum.id,
    ]);
    expect(
      (await post(s.museum.slug, await t.signIn(other.id), { field: 'photo_policy', value: 'forbidden' })).status,
    ).toBe(202);
  });

  it('a pending change of the sync or an admin for the same field also gives 409', async () => {
    const s = await scene();
    await p.admin.query(
      `INSERT INTO museum_change (museum_id, field, old, new, origin, state)
       VALUES ($1, 'website', 'null', '"https://example.org/a"', 'admin', 'pending')`,
      [s.museum.id],
    );
    const r = await post(s.museum.slug, s.token, { field: 'website', value: 'https://example.org/b' });
    expect(r.status).toBe(409);
  });

  it('the 11th report of the day is a 429 with Retry-After and leaves no row; the bucket is per member', async () => {
    const s = await scene();
    for (let i = 0; i < 10; i++) {
      const m = await p.visible(nth++);
      expect((await post(m.slug, s.token, { field: 'temp_closed', value: true })).status).toBe(202);
    }
    const last = await p.visible(nth++);
    const r = await post(last.slug, s.token, { field: 'temp_closed', value: true });
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual({ error: 'rate_limited' });
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await changesOf(last.id)).toEqual([]);
    const other = await p.newMember();
    expect((await post(last.slug, await t.signIn(other.id), { field: 'temp_closed', value: true })).status).toBe(202);
    const keys = await p.admin.query("SELECT key FROM rate_limit WHERE bucket = 'museum_report_user_day'");
    for (const k of keys.rows) expect(k.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('an unknown client address is a 429 and writes nothing', async () => {
    const s = await scene();
    t.state.peer = undefined;
    try {
      expect((await post(s.museum.slug, s.token, { field: 'temp_closed', value: true })).status).toBe(429);
    } finally {
      t.state.peer = '203.0.113.7';
    }
    expect(await changesOf(s.museum.id)).toEqual([]);
  });

  describe('while posting is paused', () => {
    beforeEach(async () => {
      await p.admin.query("UPDATE posting SET state = 'paused'");
    });
    afterAll(async () => {
      await p.admin.query("UPDATE posting SET state = 'open'");
    });
    it('is a 503 and writes nothing; it works again once open', async () => {
      const s = await scene();
      const r = await post(s.museum.slug, s.token, { field: 'temp_closed', value: true });
      expect(r.status).toBe(503);
      expect(await r.json()).toEqual({ error: 'unavailable' });
      expect(await changesOf(s.museum.id)).toEqual([]);
      await p.admin.query("UPDATE posting SET state = 'open'");
      expect((await post(s.museum.slug, s.token, { field: 'temp_closed', value: true })).status).toBe(202);
    });
  });
});

describe('logs', () => {
  it('no log line holds the note, the value, the slug or the address', async () => {
    const s = await scene();
    const note = 'Geheime notitie van een bezoeker 4711.';
    const value = 'https://geheim-voorbeeld.example.org/pad';
    const from = t.lines().length;
    expect((await post(s.museum.slug, s.token, { field: 'website', value, note })).status).toBe(202);
    expect((await post(s.museum.slug, s.token, { field: 'website', value, note })).status).toBe(409);
    expect((await post(s.museum.slug, s.token, { field: 'website', value: 'http://x.example', note })).status).toBe(
      422,
    );
    const text = JSON.stringify(t.lines().slice(from));
    expect(text.length).toBeGreaterThan(2);
    for (const secret of [note, 'geheim-voorbeeld', '4711', s.museum.slug, '203.0.113.7', s.u.id, s.u.handle]) {
      expect(text).not.toContain(secret);
    }
  });
});
