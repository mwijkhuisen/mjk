import { randomUUID } from 'node:crypto';
import { AdminChangeList } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { todayAmsterdam } from '../../../src/admin/dates.ts';
import { describeAuthz } from './authz-table.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c PR 3 (K3, K2): the change queue. GET lists what waits, oldest first, with a report's reporter handle and note;
// apply and reject call the CLI's applyChange and rejectChange. A member's report is applied through the same code
// as `admin museum flag|price|…` (the column, the verification stamp, and for website and closed_on the pin), a
// rejected report changes nothing, deciding twice is a 409, and each decision writes one audit row.

let api: AdminApi;
let admin: Staff;
let mod: Staff;
let reporter: { id: string; handle: string };
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
  admin = await api.staff('admin');
  mod = await api.staff('moderator');
  reporter = await api.p.newMember({ handle: 'melder_een' });
}, 180_000);
afterAll(() => api?.close());

const ID = randomUUID();
describeAuthz(
  () => api,
  [
    { name: 'change list', method: 'GET', path: '/api/admin/museum-changes', staff: 200, adminOnly: false },
    {
      name: 'change apply',
      method: 'POST',
      path: `/api/admin/museum-changes/${ID}/apply`,
      body: {},
      staff: 404,
      adminOnly: false,
    },
    {
      name: 'change reject',
      method: 'POST',
      path: `/api/admin/museum-changes/${ID}/reject`,
      body: {},
      staff: 404,
      adminOnly: false,
    },
  ],
);

let next = 100;
/** A museum the test owns, so the cases do not see each other's changes. */
const museum = () => api.p.visible(next++);
const sync = (museumId: string, field: string, oldV: unknown, newV: unknown) =>
  api
    .rows<{ id: string }>(
      `INSERT INTO museum_change (museum_id, field, old, new, origin, state, source, external_id)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, 'sync', 'pending', NULL, NULL) RETURNING id`,
      [museumId, field, JSON.stringify(oldV), JSON.stringify(newV)],
    )
    .then((r) => (r[0] as { id: string }).id);
/** A member's report as the route files it: `old` is the museum's current value of the field. */
const report = (museumId: string, field: string, newV: unknown, note: string | null = null) =>
  api
    .rows<{ id: string }>(
      `INSERT INTO museum_change (museum_id, field, old, new, origin, state, reporter_id, note)
       SELECT $1, $2, to_jsonb(m) -> $2, $3::jsonb, 'report', 'pending', $4, $5 FROM museum m WHERE m.id = $1
       RETURNING id`,
      [museumId, field, JSON.stringify(newV), reporter.id, note],
    )
    .then((r) => (r[0] as { id: string }).id);
const row = async (museumId: string) =>
  (
    await api.rows<Record<string, unknown>>(
      `SELECT museumkaart_status, mk_since::text, mk_until::text, mk_last_verified_at IS NOT NULL AS stamped,
         admission_adult_cents, price_verified_at IS NOT NULL AS price_stamped, photo_policy, website,
         closed_on::text, temp_closed, temp_closed_until::text, pinned_fields
       FROM museum WHERE id = $1`,
      [museumId],
    )
  )[0] as Record<string, unknown>;
const change = async (id: string) =>
  (
    await api.rows<{ state: string; decided_by: string | null; decided: boolean }>(
      'SELECT state, decided_by, decided_at IS NOT NULL AS decided FROM museum_change WHERE id = $1',
      [id],
    )
  )[0] as { state: string; decided_by: string | null; decided: boolean };
const audits = (target: string) =>
  api.rows<{ actor_id: string; actor_kind: string; action: string; target_kind: string; detail: unknown }>(
    `SELECT actor_id, actor_kind, action, target_kind, detail FROM audit_log WHERE target_id = $1 ORDER BY id`,
    [target],
  );
const totalAudit = () => api.count('SELECT count(*) AS n FROM audit_log');
const apply = (who: Staff, id: string, body: unknown = {}) =>
  who.call('POST', `/api/admin/museum-changes/${id}/apply`, body);
const reject = (who: Staff, id: string) => who.call('POST', `/api/admin/museum-changes/${id}/reject`, {});
const listFor = async (museumId: string) =>
  AdminChangeList.parse(
    (await mod.call('GET', '/api/admin/museum-changes', undefined, { query: 'limit=50' })).body,
  ).items.filter((i) => i.museum_id === museumId);

describe('GET /museum-changes', () => {
  it('lists pending changes oldest first with the reporter and the note of a report, and keeps the shapes the contract allows', async () => {
    const m = await museum();
    const s1 = await sync(m.id, 'name_en', null, 'Een naam');
    const s2 = await sync(m.id, 'coordinates', { lat: 52.1, lon: 4.2 }, { lat: 52.2, lon: 4.3 });
    const s3 = await sync(m.id, 'categories', ['art'], ['art', 'history']);
    await api.p.owner.query("UPDATE museum SET photo_policy = 'unknown' WHERE id = $1", [m.id]);
    const r1 = await report(m.id, 'photo_policy', 'no_flash', 'Zie hun site\nregel twee');
    const r = await mod.call('GET', '/api/admin/museum-changes', undefined, { query: 'limit=50' });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const items = (await listFor(m.id)).map((i) => i);
    expect(items.map((i) => i.id)).toEqual([s1, s2, s3, r1]);
    expect(items[1]).toMatchObject({
      field: 'coordinates',
      old: '{"lat":52.1,"lon":4.2}',
      new: '{"lat":52.2,"lon":4.3}',
      origin: 'sync',
      reporter_handle: null,
      note: null,
    });
    expect(items[2]).toMatchObject({ old: ['art'], new: ['art', 'history'] });
    expect(items[3]).toMatchObject({
      field: 'photo_policy',
      old: 'unknown',
      new: 'no_flash',
      origin: 'report',
      reporter_handle: 'melder_een',
      note: 'Zie hun site\nregel twee',
    });
    expect(items[3]?.age_s).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(r.body)).not.toContain('@');
  });

  it('filters by origin and pages by id', async () => {
    const m = await museum();
    await sync(m.id, 'name_en', null, 'a');
    await report(m.id, 'temp_closed', true);
    const reports = AdminChangeList.parse(
      (await admin.call('GET', '/api/admin/museum-changes', undefined, { query: 'origin=report&limit=50' })).body,
    );
    expect(reports.items.length).toBeGreaterThan(0);
    expect(reports.items.every((i) => i.origin === 'report')).toBe(true);
    const p1 = AdminChangeList.parse(
      (await admin.call('GET', '/api/admin/museum-changes', undefined, { query: 'limit=2' })).body,
    );
    expect(p1.items).toHaveLength(2);
    expect(p1.next_cursor).toBe(p1.items[1]?.id);
    const p2 = AdminChangeList.parse(
      (await admin.call('GET', '/api/admin/museum-changes', undefined, { query: `limit=2&cursor=${p1.next_cursor}` }))
        .body,
    );
    expect(p2.items[0]?.id).not.toBe(p1.items[1]?.id);
    expect([...p1.items, ...p2.items].map((i) => i.id)).toEqual([...p1.items, ...p2.items].map((i) => i.id).sort());
  });

  it('refuses a bad cursor, origin or a repeated parameter before SQL, and a read writes no row', async () => {
    const audit = await totalAudit();
    for (const query of ['cursor=nope', "cursor=x'y", 'origin=other', 'limit=1&limit=2', 'foo=1']) {
      expect((await mod.call('GET', '/api/admin/museum-changes', undefined, { query })).status, query).toBe(400);
    }
    expect(await totalAudit()).toBe(audit);
  });
});

describe('a member report is applied through the CLI code', () => {
  it('museumkaart_status participating: the status, the verification stamp, no end date', async () => {
    const m = await museum();
    const id = await report(m.id, 'museumkaart_status', 'participating');
    const r = await apply(mod, id);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ outcome: 'applied' });
    expect(await row(m.id)).toMatchObject({ museumkaart_status: 'participating', stamped: true, mk_until: null });
    expect(await change(id)).toEqual({ state: 'applied', decided_by: mod.id, decided: true });
    expect(await audits(id)).toEqual([
      {
        actor_id: mod.id,
        actor_kind: 'moderator',
        action: 'museum_change.apply',
        target_kind: 'museum_change',
        detail: { field: 'museumkaart_status', origin: 'report' },
      },
    ]);
    // The columns it set leave their own changes, as the CLI's flag does.
    const own = await api.rows<{ field: string; decided_by: string }>(
      "SELECT field, decided_by FROM museum_change WHERE museum_id = $1 AND origin = 'admin' ORDER BY field",
      [m.id],
    );
    expect(own).toEqual([
      { field: 'mk_last_verified_at', decided_by: mod.id },
      { field: 'museumkaart_status', decided_by: mod.id },
    ]);
  });

  it('museumkaart_status left: the end date the CHECKs need (today) and the stamp', async () => {
    const m = await museum();
    await api.p.owner.query("UPDATE museum SET museumkaart_status = 'participating' WHERE id = $1", [m.id]);
    const id = await report(m.id, 'museumkaart_status', 'left');
    expect((await apply(admin, id)).status).toBe(200);
    expect(await row(m.id)).toMatchObject({ museumkaart_status: 'left', mk_until: todayAmsterdam(), stamped: true });
  });

  it('admission_adult_cents: the price and its verification stamp', async () => {
    const m = await museum();
    const id = await report(m.id, 'admission_adult_cents', 1850);
    expect((await apply(mod, id)).status).toBe(200);
    expect(await row(m.id)).toMatchObject({ admission_adult_cents: 1850, price_stamped: true });
  });

  it('photo_policy', async () => {
    const m = await museum();
    const id = await report(m.id, 'photo_policy', 'forbidden');
    expect((await apply(mod, id)).status).toBe(200);
    expect(await row(m.id)).toMatchObject({ photo_policy: 'forbidden' });
  });

  it('temp_closed true, then false, which also clears the date', async () => {
    const m = await museum();
    const on = await report(m.id, 'temp_closed', true);
    expect((await apply(mod, on)).status).toBe(200);
    expect(await row(m.id)).toMatchObject({ temp_closed: true });
    await api.p.owner.query("UPDATE museum SET temp_closed_until = '2026-12-24' WHERE id = $1", [m.id]);
    const off = await report(m.id, 'temp_closed', false);
    expect((await apply(mod, off)).status).toBe(200);
    expect(await row(m.id)).toMatchObject({ temp_closed: false, temp_closed_until: null });
  });

  it('website: the column and the pin, so the next sync does not revert it', async () => {
    const m = await museum();
    const id = await report(m.id, 'website', 'https://nieuw.example.org/');
    expect((await apply(mod, id)).status).toBe(200);
    expect(await row(m.id)).toMatchObject({ website: 'https://nieuw.example.org/', pinned_fields: ['website'] });
    const pins = await api.rows<{ new: unknown; decided_by: string }>(
      "SELECT new, decided_by FROM museum_change WHERE museum_id = $1 AND field = 'pinned_fields'",
      [m.id],
    );
    expect(pins).toEqual([{ new: ['website'], decided_by: mod.id }]);
  });

  it('closed_on: the column and the pin', async () => {
    const m = await museum();
    const id = await report(m.id, 'closed_on', '2026-10-31');
    expect((await apply(mod, id)).status).toBe(200);
    expect(await row(m.id)).toMatchObject({ closed_on: '2026-10-31', pinned_fields: ['closed_on'] });
  });

  it('a second apply of the same row is a 409 and writes nothing more', async () => {
    const m = await museum();
    const id = await report(m.id, 'photo_policy', 'allowed');
    expect((await apply(mod, id)).status).toBe(200);
    const audit = await totalAudit();
    const again = await apply(admin, id);
    expect(again.status).toBe(409);
    expect(again.body).toEqual({ error: 'conflict', fields: ['not_pending'] });
    expect((await reject(admin, id)).status).toBe(409);
    expect(await totalAudit()).toBe(audit);
    expect(await change(id)).toMatchObject({ state: 'applied', decided_by: mod.id });
  });

  it('a stored value the contract refuses (or a field a report cannot carry) changes nothing and stays pending', async () => {
    const m = await museum();
    const before = await row(m.id);
    const audit = await totalAudit();
    for (const [field, value] of [
      ['website', 'http://plain.example.org'],
      ['admission_adult_cents', 99999],
      ['museumkaart_status', 'unknown'],
      ['photo_policy', 'sometimes'],
      ['name', 'Ander'],
    ] as const) {
      const id = await report(m.id, field, value);
      const r = await apply(mod, id);
      expect(r.status, field).toBe(422);
      expect(await change(id), field).toMatchObject({ state: 'pending', decided: false });
    }
    expect(await row(m.id)).toEqual(before);
    expect(await totalAudit()).toBe(audit);
  });

  it("a staff member's own report is a 409 `self` for them, apply and reject, and another staff member decides it", async () => {
    const m = await museum();
    const id = (
      (
        await api.rows<{ id: string }>(
          `INSERT INTO museum_change (museum_id, field, old, new, origin, state, reporter_id)
           VALUES ($1, 'website', 'null'::jsonb, '"https://eigen.example.org/"'::jsonb, 'report', 'pending', $2)
           RETURNING id`,
          [m.id, mod.id],
        )
      )[0] as { id: string }
    ).id;
    const before = await row(m.id);
    const audit = await totalAudit();
    for (const r of [await apply(mod, id), await reject(mod, id)]) {
      expect(r.status).toBe(409);
      expect(r.body).toEqual({ error: 'conflict', fields: ['self'] });
    }
    expect(await change(id)).toMatchObject({ state: 'pending', decided: false });
    expect(await row(m.id)).toEqual(before);
    expect(await totalAudit()).toBe(audit);
    expect((await apply(admin, id)).status).toBe(200);
    expect(await change(id)).toMatchObject({ state: 'applied', decided_by: admin.id });
  });

  it('a report whose field was curated after it was filed is a 409 `stale`, changes nothing, and can be rejected', async () => {
    const m = await museum();
    await api.p.owner.query("UPDATE museum SET photo_policy = 'unknown' WHERE id = $1", [m.id]);
    const id = await report(m.id, 'photo_policy', 'allowed');
    await api.p.owner.query("UPDATE museum SET photo_policy = 'forbidden' WHERE id = $1", [m.id]);
    const before = await row(m.id);
    const audit = await totalAudit();
    const r = await apply(mod, id);
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: 'conflict', fields: ['stale'] });
    expect(await row(m.id)).toEqual(before);
    expect(await change(id)).toMatchObject({ state: 'pending', decided: false });
    expect(await totalAudit()).toBe(audit);
    expect((await reject(mod, id)).status).toBe(200);
  });

  it('an applied report supersedes the other news that waits for the same field', async () => {
    const m = await museum();
    // A sync row names its source (a report's is NULL, so both wait at once under the one-pending index).
    const other = (
      (
        await api.rows<{ id: string }>(
          `INSERT INTO museum_change (museum_id, field, old, new, origin, state, source)
           VALUES ($1, 'website', 'null'::jsonb, '"https://sync.example.org/"'::jsonb, 'sync', 'pending', 'wikidata')
           RETURNING id`,
          [m.id],
        )
      )[0] as { id: string }
    ).id;
    const elsewhere = await sync(m.id, 'name_en', null, 'Een naam');
    const id = await report(m.id, 'website', 'https://meld.example.org/');
    expect((await apply(mod, id)).status).toBe(200);
    expect(await change(other)).toMatchObject({ state: 'superseded' });
    expect(await change(elsewhere)).toMatchObject({ state: 'pending' });
  });

  it('a presence choice is only for a presence change', async () => {
    const m = await museum();
    const id = await report(m.id, 'photo_policy', 'allowed');
    expect((await apply(mod, id, { choice: 'hide' })).status).toBe(422);
    expect(await change(id)).toMatchObject({ state: 'pending' });
  });
});

describe('a rejected report', () => {
  it('changes nothing but its own state, and writes one museum_change.reject row', async () => {
    const m = await museum();
    const before = await row(m.id);
    const id = await report(m.id, 'website', 'https://nee.example.org/');
    const r = await reject(mod, id);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ outcome: 'rejected' });
    expect(await row(m.id)).toEqual(before);
    expect(await change(id)).toEqual({ state: 'rejected', decided_by: mod.id, decided: true });
    expect(await audits(id)).toEqual([
      {
        actor_id: mod.id,
        actor_kind: 'moderator',
        action: 'museum_change.reject',
        target_kind: 'museum_change',
        detail: { field: 'website', origin: 'report' },
      },
    ]);
    expect(
      await api.count("SELECT count(*) AS n FROM museum_change WHERE museum_id = $1 AND origin = 'admin'", [m.id]),
    ).toBe(0);
  });
});

describe("the sync's changes", () => {
  it('apply a column as before (no pin) and name the field in the audit row', async () => {
    const m = await museum();
    const id = await sync(m.id, 'website', null, 'https://sync.example.org/');
    expect((await apply(mod, id)).status).toBe(200);
    expect(await row(m.id)).toMatchObject({ website: 'https://sync.example.org/', pinned_fields: [] });
    expect((await audits(id))[0]).toMatchObject({
      action: 'museum_change.apply',
      detail: { field: 'website', origin: 'sync' },
    });
  });

  it('a presence change: keep rejects it, hide hides the museum, close sets the date (not in the future)', async () => {
    const keep = await museum();
    const kept = await sync(keep.id, 'presence', null, true);
    expect((await apply(mod, kept)).status).toBe(422); // needs a choice
    expect((await apply(mod, kept, { choice: 'keep' })).body).toEqual({ outcome: 'rejected' });
    expect((await audits(kept))[0]).toMatchObject({ action: 'museum_change.reject' });

    const hide = await museum();
    const hid = await sync(hide.id, 'presence', null, true);
    expect((await apply(mod, hid, { choice: 'hide' })).body).toEqual({ outcome: 'applied' });
    expect(await api.count('SELECT count(*) AS n FROM museum WHERE id = $1 AND hidden', [hide.id])).toBe(1);

    const close = await museum();
    const closed = await sync(close.id, 'presence', null, true);
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    expect((await apply(mod, closed, { choice: 'close', date: future })).status).toBe(422);
    // A date before 1800 is refused before SQL (year 0000 would be a 500 that logs the value).
    expect((await apply(mod, closed, { choice: 'close', date: '0000-01-01' })).body).toEqual({
      error: 'invalid',
      fields: ['date'],
    });
    expect((await apply(mod, closed, { choice: 'close' })).status).toBe(400);
    expect((await apply(mod, closed, { choice: 'close', date: '2026-10-01' })).body).toEqual({ outcome: 'applied' });
    expect(await row(close.id)).toMatchObject({ closed_on: '2026-10-01' });
  });

  it('an unknown change is a 404, a bad id a 400, and neither logs', async () => {
    const audit = await totalAudit();
    expect((await apply(mod, randomUUID())).status).toBe(404);
    expect((await reject(mod, randomUUID())).status).toBe(404);
    expect((await apply(mod, 'nope')).status).toBe(400);
    expect((await mod.call('POST', `/api/admin/museum-changes/${ID}/apply`, { x: 1 })).status).toBe(400);
    expect(await totalAudit()).toBe(audit);
  });
});
