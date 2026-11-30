import { randomUUID } from 'node:crypto';
import { AdminMuseumDetail, AdminMuseumList } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLI_ACTOR, flagMuseum, priceMuseum, type Trx } from '../../../src/museums/curation.ts';
import { describeAuthz } from './authz-table.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c PR 3 (K3): GET/POST /museums and GET/PATCH /museums/:id, for admins. Writes call the CLI's functions on one
// transaction: one audit row per call (codes and counts), none for a read or a refusal; the same results as the
// CLI; a museum added by hand has no QID, a unique slug and queues the score recompute.

let api: AdminApi;
let admin: Staff;
let mod: Staff;
let gm: string;
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
  admin = await api.staff('admin');
  mod = await api.staff('moderator');
  await api.p.admin.query(
    "INSERT INTO municipality (cbs_code, name) VALUES ('GM0363', 'Amsterdam') ON CONFLICT DO NOTHING",
  );
  gm = 'GM0363';
}, 180_000);
afterAll(() => api?.close());

const ID = randomUUID();
const CREATE = { name: 'Authz Museum', place: 'Zwolle', municipality_code: 'GM0363', lat: 52.5, lon: 6.1 };
describeAuthz(
  () => api,
  [
    { name: 'museum list', method: 'GET', path: '/api/admin/museums', staff: 200, adminOnly: true },
    { name: 'museum detail', method: 'GET', path: `/api/admin/museums/${ID}`, staff: 404, adminOnly: true },
    { name: 'museum create', method: 'POST', path: '/api/admin/museums', body: CREATE, staff: 201, adminOnly: true },
    {
      name: 'museum patch',
      method: 'PATCH',
      path: `/api/admin/museums/${ID}`,
      body: { hidden: true },
      staff: 404,
      adminOnly: true,
    },
  ],
);

const audits = (target: string) =>
  api.rows<{ actor_id: string; actor_kind: string; action: string; target_kind: string; detail: unknown }>(
    `SELECT actor_id, actor_kind, action, target_kind, detail FROM audit_log WHERE target_id = $1 ORDER BY id`,
    [target],
  );
const totalAudit = () => api.count('SELECT count(*) AS n FROM audit_log');
const detail = async (id: string) =>
  AdminMuseumDetail.parse((await admin.call('GET', `/api/admin/museums/${id}`)).body);

describe('GET /museums', () => {
  it('lists by slug with a keyset cursor; q is a substring of the name or slug, or an exact QID', async () => {
    const first = await admin.call('GET', '/api/admin/museums', undefined, { query: 'limit=5' });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    const p1 = AdminMuseumList.parse(first.body);
    expect(p1.items).toHaveLength(5);
    expect(p1.next_cursor).toBe(p1.items[4]?.slug);
    const p2 = AdminMuseumList.parse(
      (await admin.call('GET', '/api/admin/museums', undefined, { query: `limit=5&cursor=${p1.next_cursor}` })).body,
    );
    const slugs = [...p1.items, ...p2.items].map((m) => m.slug);
    expect(slugs).toEqual([...slugs].sort());
    expect(new Set(slugs).size).toBe(10);

    const one = p1.items[0];
    if (one === undefined) throw new Error('empty catalogue');
    const hit = AdminMuseumList.parse(
      (
        await admin.call('GET', '/api/admin/museums', undefined, {
          query: `q=${encodeURIComponent(one.name.toUpperCase())}`,
        })
      ).body,
    );
    expect(hit.items.map((m) => m.id)).toContain(one.id);
    const none = AdminMuseumList.parse(
      (await admin.call('GET', '/api/admin/museums', undefined, { query: 'q=zzzzzzzz%25_nothing' })).body,
    );
    expect(none.items).toEqual([]);
  });

  it('refuses a cursor that is not a slug, an unknown parameter and a repeated one, before SQL', async () => {
    for (const query of ['cursor=Not_A_Slug', 'cursor=a--b', 'x=1', 'limit=5&limit=6', 'limit=0']) {
      const r = await admin.call('GET', '/api/admin/museums', undefined, { query });
      expect(r.status, query).toBe(400);
    }
  });
});

describe('POST /museums', () => {
  it('adds a museum by hand: no QID, a unique slug, the recompute queued, one museum.add row', async () => {
    const jobs = await api.count("SELECT count(*) AS n FROM job WHERE kind = 'stats_recompute' AND state = 'queued'");
    const r = await admin.call('POST', '/api/admin/museums', {
      name: 'Het Handmuseum',
      place: 'Zwolle',
      municipality_code: gm,
      lat: 52.51,
      lon: 6.09,
      website: 'https://handmuseum.example.org/',
      categories: ['art', 'history'],
    });
    expect(r.status).toBe(201);
    const d = AdminMuseumDetail.parse(r.body);
    expect(d).toMatchObject({
      slug: 'het-handmuseum',
      wikidata_qid: null,
      rce_id: null,
      museumkaart_status: 'unknown',
      hidden: false,
      categories: ['art', 'history'],
      pinned_fields: [],
      review_count: 0,
      pending_changes: 0,
    });
    expect(await audits(d.id)).toEqual([
      { actor_id: admin.id, actor_kind: 'admin', action: 'museum.add', target_kind: 'museum', detail: {} },
    ]);
    expect(await api.count("SELECT count(*) AS n FROM job WHERE kind = 'stats_recompute' AND state = 'queued'")).toBe(
      Math.max(jobs, 1),
    );
    // The same name again gets another slug (place, then a number): a slug is never taken twice.
    const again = AdminMuseumDetail.parse(
      (await admin.call('POST', '/api/admin/museums', { ...CREATE, name: 'Het Handmuseum', place: 'Zwolle' })).body,
    );
    expect(again.slug).toBe('het-handmuseum-zwolle');
  });

  it('refuses what the data refuses with a fixed 422 and writes nothing', async () => {
    const museums = await api.count('SELECT count(*) AS n FROM museum');
    const audit = await totalAudit();
    // A municipality that does not exist.
    const unknown = await admin.call('POST', '/api/admin/museums', { ...CREATE, municipality_code: 'GM9999' });
    expect(unknown.status).toBe(422);
    expect(unknown.body).toEqual({ error: 'invalid', fields: ['check_failed'] });
    // The contract's own refusals: coordinates outside the Netherlands, an http link, an extra key, no body.
    for (const body of [
      { ...CREATE, lat: 10 },
      { ...CREATE, website: 'http://x.example.org' },
      { ...CREATE, wikidata_qid: 'Q5' },
      undefined,
    ]) {
      expect((await admin.call('POST', '/api/admin/museums', body)).status).toBe(400);
    }
    expect(await api.count('SELECT count(*) AS n FROM museum')).toBe(museums);
    expect(await totalAudit()).toBe(audit);
  });
});

describe('PATCH /museums/:id', () => {
  it('edits the curated fields through the CLI code, with one museum.curate row and one change per column', async () => {
    const m = await api.p.visible(30);
    const before = await detail(m.id);
    const r = await admin.call('PATCH', `/api/admin/museums/${m.id}`, {
      museumkaart_status: 'participating',
      mk_last_verified_at: '2026-11-20T10:00:00Z',
      admission_adult_cents: 1750,
      price_verified_at: '2026-11-21T10:00:00Z',
      photo_policy: 'no_flash',
      temp_closed: true,
      temp_closed_until: '2026-12-31',
    });
    expect(r.status).toBe(200);
    const d = AdminMuseumDetail.parse(r.body);
    expect(d).toMatchObject({
      museumkaart_status: 'participating',
      mk_last_verified_at: '2026-11-20T10:00:00.000Z',
      admission_adult_cents: 1750,
      price_verified_at: '2026-11-21T10:00:00.000Z',
      photo_policy: 'no_flash',
      temp_closed: true,
      temp_closed_until: '2026-12-31',
    });
    expect(before.museumkaart_status).not.toBe('participating');
    expect(await audits(m.id)).toEqual([
      {
        actor_id: admin.id,
        actor_kind: 'admin',
        action: 'museum.curate',
        target_kind: 'museum',
        detail: { changed: 7 },
      },
    ]);
    const changes = await api.rows<{ field: string; origin: string; state: string; decided_by: string }>(
      "SELECT field, origin, state, decided_by FROM museum_change WHERE museum_id = $1 AND origin = 'admin' ORDER BY field",
      [m.id],
    );
    expect(changes.map((c) => c.field)).toEqual([
      'admission_adult_cents',
      'mk_last_verified_at',
      'museumkaart_status',
      'photo_policy',
      'price_verified_at',
      'temp_closed',
      'temp_closed_until',
    ]);
    expect(changes.every((c) => c.state === 'applied' && c.decided_by === admin.id)).toBe(true);
  });

  it('a status or a price by PATCH leaves the same row as `museum flag` and `museum price` (stamps, mk_until)', async () => {
    const [a, b] = [await api.p.visible(40), await api.p.visible(41)];
    const COLS = `museumkaart_status, mk_since::text, mk_until::text, admission_adult_cents,
      mk_last_verified_at, price_verified_at`;
    const row = async (id: string) =>
      (await api.rows<Record<string, unknown>>(`SELECT ${COLS} FROM museum WHERE id = $1`, [id]))[0] as Record<
        string,
        unknown
      >;
    for (const id of [a.id, b.id]) {
      await api.p.owner.query(
        `UPDATE museum SET museumkaart_status = 'left', mk_since = '2020-01-01', mk_until = '2025-06-30',
           mk_last_verified_at = '2024-01-01Z', admission_adult_cents = 900, price_verified_at = '2023-01-01Z'
         WHERE id = $1`,
        [id],
      );
    }
    const cli = (work: (trx: Trx) => Promise<unknown>) => api.p.db.transaction().execute(work);
    // Without the stamps, the two rows match exactly; the stamps are now on both (the old ones were years ago).
    const same = async (t0: number) => {
      const [ra, rb] = [await row(a.id), await row(b.id)];
      for (const r of [ra, rb]) {
        expect((r.mk_last_verified_at as Date).getTime()).toBeGreaterThanOrEqual(t0 - 1000);
        expect((r.price_verified_at as Date).getTime()).toBeGreaterThanOrEqual(t0 - 1000);
      }
      const bare = (r: Record<string, unknown>) => ({ ...r, mk_last_verified_at: 0, price_verified_at: 0 });
      expect(bare(ra)).toEqual(bare(rb));
      return ra;
    };
    const t0 = Date.now();

    // A price: stamped now, as `museum price` does.
    expect((await admin.call('PATCH', `/api/admin/museums/${a.id}`, { admission_adult_cents: 1500 })).status).toBe(200);
    await cli((trx) => priceMuseum(trx, CLI_ACTOR, b.id, 1500));
    // left → participating: mk_until cleared and the flag stamped, as `museum flag` does.
    expect(
      (await admin.call('PATCH', `/api/admin/museums/${a.id}`, { museumkaart_status: 'participating' })).status,
    ).toBe(200);
    await cli((trx) => flagMuseum(trx, CLI_ACTOR, b.id, 'participating', {}));
    expect(await same(t0)).toMatchObject({
      museumkaart_status: 'participating',
      mk_until: null,
      admission_adult_cents: 1500,
    });
    // → left with its end date.
    expect(
      (await admin.call('PATCH', `/api/admin/museums/${a.id}`, { museumkaart_status: 'left', mk_until: '2026-10-01' }))
        .status,
    ).toBe(200);
    await cli((trx) => flagMuseum(trx, CLI_ACTOR, b.id, 'left', { until: '2026-10-01' }));
    expect(await same(t0)).toMatchObject({ museumkaart_status: 'left', mk_until: '2026-10-01' });

    // A stamp the body sends wins.
    const r = AdminMuseumDetail.parse(
      (
        await admin.call('PATCH', `/api/admin/museums/${a.id}`, {
          admission_adult_cents: 1600,
          price_verified_at: '2026-11-01T00:00:00Z',
        })
      ).body,
    );
    expect(r.price_verified_at).toBe('2026-11-01T00:00:00.000Z');
  });

  it('refuses a date before 1800 with 422 invalid before SQL, and logs nothing', async () => {
    const m = await api.p.visible(42);
    const audit = await totalAudit();
    for (const [body, field] of [
      [{ closed_on: '0000-01-01' }, 'closed_on'],
      [{ mk_since: '1799-12-31' }, 'mk_since'],
      [{ price_verified_at: '0000-01-01T00:00:00Z' }, 'price_verified_at'],
    ] as const) {
      const res = await admin.call('PATCH', `/api/admin/museums/${m.id}`, body);
      expect(res.status, field).toBe(422);
      expect(res.body).toEqual({ error: 'invalid', fields: [field] });
    }
    expect(await totalAudit()).toBe(audit);
  });

  it('hiding a museum queues the recompute, as the CLI and the import do', async () => {
    const m = await api.p.visible(31);
    expect((await admin.call('PATCH', `/api/admin/museums/${m.id}`, { hidden: true })).status).toBe(200);
    expect(await api.count("SELECT count(*) AS n FROM job WHERE kind = 'stats_recompute' AND state = 'queued'")).toBe(
      1,
    );
    expect((await detail(m.id)).hidden).toBe(true);
  });

  it('adds and removes pins with one museum.pin row each, and a pin set that does not change still logs', async () => {
    const m = await api.p.visible(32);
    const add = AdminMuseumDetail.parse(
      (
        await admin.call('PATCH', `/api/admin/museums/${m.id}`, {
          pinned_fields: { add: ['website', 'closed_on', 'lat'] },
        })
      ).body,
    );
    expect(add.pinned_fields).toEqual(['lat', 'lon', 'website', 'closed_on']);
    const rm = AdminMuseumDetail.parse(
      (await admin.call('PATCH', `/api/admin/museums/${m.id}`, { pinned_fields: { remove: ['website'] } })).body,
    );
    expect(rm.pinned_fields).toEqual(['lat', 'lon', 'closed_on']);
    const a = await audits(m.id);
    expect(a.map((x) => [x.action, x.detail])).toEqual([
      ['museum.pin', { unpin: false, changed: true }],
      ['museum.pin', { unpin: true, changed: true }],
    ]);
    // Together with a column: one row per call of the shared code.
    await admin.call('PATCH', `/api/admin/museums/${m.id}`, {
      photo_policy: 'forbidden',
      pinned_fields: { add: ['name'] },
    });
    expect((await audits(m.id)).map((x) => x.action)).toEqual([
      'museum.pin',
      'museum.pin',
      'museum.curate',
      'museum.pin',
    ]);
  });

  it('refuses a value the CHECKs refuse with a fixed 422 and changes and logs nothing', async () => {
    const m = await api.p.visible(33);
    const audit = await totalAudit();
    const before = await detail(m.id);
    // `left` with no end date anywhere, and a temporary closing date on a museum that is not closed.
    const left = await admin.call('PATCH', `/api/admin/museums/${m.id}`, { museumkaart_status: 'left' });
    expect(left.body).toEqual({ error: 'invalid', fields: ['check_failed'] });
    expect(left.status).toBe(422);
    expect(
      (
        await admin.call('PATCH', `/api/admin/museums/${m.id}`, {
          mk_since: '2026-05-01',
          temp_closed_until: '2026-06-01',
        })
      ).status,
    ).toBe(422);
    // A partly valid body is refused whole: nothing of it is kept.
    const mixed = await admin.call('PATCH', `/api/admin/museums/${m.id}`, {
      photo_policy: 'forbidden',
      pinned_fields: { add: ['name'] },
      temp_closed_until: '2026-12-01',
    });
    expect(mixed.status).toBe(422);
    // The contract's refusals: nothing to change, an unknown key, a bad price, an add that is also a remove.
    for (const body of [
      {},
      { slug: 'x' },
      { admission_adult_cents: 20001 },
      { pinned_fields: { add: ['name'], remove: ['name'] } },
      { pinned_fields: { add: ['wikidata_qid'] } },
    ]) {
      expect((await admin.call('PATCH', `/api/admin/museums/${m.id}`, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await detail(m.id)).toEqual(before);
    expect(await totalAudit()).toBe(audit);
  });

  it('a moderator is refused, an unknown museum is a 404, and neither logs', async () => {
    const m = await api.p.visible(34);
    const audit = await totalAudit();
    expect((await mod.call('PATCH', `/api/admin/museums/${m.id}`, { hidden: true })).status).toBe(403);
    expect((await admin.call('PATCH', `/api/admin/museums/${randomUUID()}`, { hidden: true })).status).toBe(404);
    expect((await admin.call('PATCH', '/api/admin/museums/not-a-uuid', { hidden: true })).status).toBe(400);
    expect((await detail(m.id)).hidden).toBe(false);
    expect(await totalAudit()).toBe(audit);
  });

  it('a read writes no audit row', async () => {
    const audit = await totalAudit();
    await admin.call('GET', '/api/admin/museums');
    await admin.call('GET', `/api/admin/museums/${(await api.p.visible(1)).id}`);
    expect(await totalAudit()).toBe(audit);
  });
});

describe('GET /museums/:id', () => {
  it('counts the visible reviews and the changes that wait', async () => {
    const r = await api.review();
    await api.p.owner.query(
      "INSERT INTO museum_change (museum_id, field, old, new, origin, state) VALUES ($1, 'name_en', 'null', '\"x\"', 'sync', 'pending')",
      [r.museumId],
    );
    const d = await detail(r.museumId);
    expect(d.review_count).toBe(1);
    expect(d.pending_changes).toBe(1);
  });
});
