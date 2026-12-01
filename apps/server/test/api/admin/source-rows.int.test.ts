import { randomUUID } from 'node:crypto';
import { AdminMatchList } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeAuthz } from './authz-table.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c PR 3 (K3): the match queue, for admins. GET /source-rows lists the rows no rule could place with their
// candidate museums and pages by (source, external_id); POST /source-rows/:source/:external_id/match calls the CLI's
// resolveMatch (link, new, ignore) with one `source_row.match` audit row, and none for a refusal or a read.

let api: AdminApi;
let admin: Staff;
let mod: Staff;
let run: string;
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
  admin = await api.staff('admin');
  mod = await api.staff('moderator');
  run = (
    (
      await api.rows<{ id: string }>("INSERT INTO museum_sync_run (mode) VALUES ('sync') RETURNING id::text AS id")
    )[0] as {
      id: string;
    }
  ).id;
}, 180_000);
afterAll(() => api?.close());

describeAuthz(
  () => api,
  [
    { name: 'match queue', method: 'GET', path: '/api/admin/source-rows', staff: 200, adminOnly: true },
    {
      name: 'match resolve',
      method: 'POST',
      path: '/api/admin/source-rows/wikidata/Q1/match',
      body: { action: 'ignore' },
      staff: 404,
      adminOnly: true,
    },
  ],
);

const HASH = 'a'.repeat(64);
const wikidata = (qid: string, name: string) => ({
  qid,
  name,
  nameEn: null,
  descriptionNl: null,
  descriptionEn: null,
  aliases: [],
  lat: 52.1,
  lon: 5.1,
  website: null,
  street: null,
  houseNumber: null,
  postcode: null,
  place: 'Utrecht',
  municipalityCode: null,
  municipalityName: null,
  provinceCode: null,
  registered: false,
  museumnlUrl: null,
  commonsFile: null,
  classes: [],
  dissolvedOn: null,
});
async function sourceRow(
  source: 'wikidata' | 'rce',
  externalId: string,
  payload: unknown,
  o: { state?: string; reason?: string | null; candidates?: string[]; gone?: boolean } = {},
) {
  await api.rows(
    `INSERT INTO museum_source_row (source, external_id, payload, hash, run_id, match_state, match_reason, candidate_ids,
       gone_since_run_id)
     VALUES ($1, $2, $3::jsonb, $4, $5::bigint, $6, $7, $8::uuid[], $9::bigint)`,
    [
      source,
      externalId,
      JSON.stringify(payload),
      HASH,
      run,
      o.state ?? 'new',
      o.reason === undefined ? 'no_candidate' : o.reason,
      o.candidates ?? [],
      o.gone === true ? run : null,
    ],
  );
}
const audits = () =>
  api.rows<{
    actor_id: string;
    actor_kind: string;
    action: string;
    target_kind: string;
    target_id: string | null;
    detail: unknown;
  }>(
    "SELECT actor_id, actor_kind, action, target_kind, target_id, detail FROM audit_log WHERE action = 'source_row.match' ORDER BY id",
  );
const totalAudit = () => api.count('SELECT count(*) AS n FROM audit_log');
const resolve = (source: string, id: string, body: unknown) =>
  admin.call('POST', `/api/admin/source-rows/${source}/${encodeURIComponent(id)}/match`, body);
const rowState = async (source: string, id: string) =>
  (
    await api.rows<{ match_state: string; matched_museum_id: string | null; match_rule: string | null }>(
      'SELECT match_state, matched_museum_id, match_rule FROM museum_source_row WHERE source = $1 AND external_id = $2',
      [source, id],
    )
  )[0];

describe('GET /source-rows', () => {
  it('lists the queue with the candidates, and leaves out matched, ignored and dropped rows', async () => {
    const a = await api.p.visible(40);
    const b = await api.p.visible(41);
    await sourceRow('wikidata', 'Q8001', wikidata('Q8001', 'Eerste'), {
      state: 'ambiguous',
      reason: 'ambiguous',
      candidates: [a.id, b.id],
    });
    await sourceRow('wikidata', 'Q8002', wikidata('Q8002', 'Tweede'));
    await sourceRow(
      'rce',
      'rce.8003:x',
      { rceId: 'rce.8003:x', name: 'Derde', place: 'Delft' },
      { reason: 'qid_link' },
    );
    await sourceRow('wikidata', 'Q8004', wikidata('Q8004', 'Matched'), { state: 'ignored' });
    await sourceRow('wikidata', 'Q8005', wikidata('Q8005', 'Dropped'), { gone: true });
    const r = await admin.call('GET', '/api/admin/source-rows', undefined, { query: 'limit=50' });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const { items } = AdminMatchList.parse(r.body);
    expect(items.map((i) => `${i.source}:${i.external_id}`)).toEqual([
      'rce:rce.8003:x',
      'wikidata:Q8001',
      'wikidata:Q8002',
    ]);
    const first = items.find((i) => i.external_id === 'Q8001');
    expect(first).toMatchObject({ reason: 'ambiguous', name: 'Eerste', place: 'Utrecht' });
    expect(first?.candidates.map((c) => c.id)).toEqual([a.id, b.id]);
    expect(items.find((i) => i.source === 'rce')).toMatchObject({ name: 'Derde', place: 'Delft', reason: 'qid_link' });
  });

  it('pages by the pair, with an opaque cursor', async () => {
    const p1 = AdminMatchList.parse(
      (await admin.call('GET', '/api/admin/source-rows', undefined, { query: 'limit=2' })).body,
    );
    expect(p1.items).toHaveLength(2);
    expect(p1.next_cursor).not.toBeNull();
    const p2 = AdminMatchList.parse(
      (await admin.call('GET', '/api/admin/source-rows', undefined, { query: `limit=2&cursor=${p1.next_cursor}` }))
        .body,
    );
    expect(p2.items.map((i) => i.external_id)).toEqual(['Q8002']);
    expect(p2.next_cursor).toBeNull();
  });

  it('refuses a cursor that is not a key of ours before SQL', async () => {
    const enc = (s: string) => Buffer.from(s).toString('base64url');
    for (const cursor of ['nope', enc('wikidata:Q1;drop'), enc('other:Q1'), enc("rce:x'y"), enc('wikidata:q1')]) {
      expect(
        (await admin.call('GET', '/api/admin/source-rows', undefined, { query: `cursor=${cursor}` })).status,
        cursor,
      ).toBe(400);
    }
  });
});

describe('POST /source-rows/:source/:external_id/match', () => {
  it('ignore: the row is ignored and one row says so, with the source key and no more', async () => {
    await sourceRow('wikidata', 'Q8101', wikidata('Q8101', 'Negeer'));
    const r = await resolve('wikidata', 'Q8101', { action: 'ignore' });
    expect([r.status, r.body]).toEqual([200, { outcome: 'ignored', slug: null }]);
    expect(await rowState('wikidata', 'Q8101')).toMatchObject({ match_state: 'ignored' });
    expect(await audits()).toEqual([
      {
        actor_id: admin.id,
        actor_kind: 'admin',
        action: 'source_row.match',
        target_kind: 'museum_source_row',
        target_id: null,
        detail: { source: 'wikidata', external_id: 'Q8101', action: 'ignore' },
      },
    ]);
  });

  it('museum: links the row and sets the QID of a museum that has none; another QID needs replace_qid', async () => {
    const free = await api.p.visible(50);
    await api.p.owner.query('UPDATE museum SET wikidata_qid = NULL WHERE id = $1', [free.id]);
    await sourceRow('wikidata', 'Q8102', wikidata('Q8102', 'Koppel'));
    const r = await resolve('wikidata', 'Q8102', { action: 'museum', museum: free.id });
    expect([
      r.status,
      (r.body as { outcome: string; slug: string }).outcome,
      (r.body as { slug: string }).slug,
    ]).toEqual([200, 'linked', free.slug]);
    expect(await rowState('wikidata', 'Q8102')).toMatchObject({
      match_state: 'matched',
      matched_museum_id: free.id,
      match_rule: 'admin',
    });
    expect(
      await api.count("SELECT count(*) AS n FROM museum WHERE id = $1 AND wikidata_qid = 'Q8102'", [free.id]),
    ).toBe(1);

    const held = await api.p.visible(51);
    await api.p.owner.query("UPDATE museum SET wikidata_qid = 'Q7777' WHERE id = $1", [held.id]);
    await sourceRow('wikidata', 'Q8103', wikidata('Q8103', 'Botsing'));
    const audit = await totalAudit();
    const clash = await resolve('wikidata', 'Q8103', { action: 'museum', museum: held.id });
    expect([clash.status, clash.body]).toEqual([409, { error: 'conflict', fields: ['qid_conflict'] }]);
    expect(await rowState('wikidata', 'Q8103')).toMatchObject({ match_state: 'new' });
    expect(await totalAudit()).toBe(audit);
    const replaced = await resolve('wikidata', 'Q8103', { action: 'museum', museum: held.id, replace_qid: true });
    expect(replaced.status).toBe(200);
    expect(
      await api.count("SELECT count(*) AS n FROM museum WHERE id = $1 AND wikidata_qid = 'Q8103'", [held.id]),
    ).toBe(1);
  });

  it('museum: an RCE row links by its id, and a museum that has another one refuses', async () => {
    const free = await api.p.visible(52);
    await api.p.owner.query('UPDATE museum SET rce_id = NULL WHERE id = $1', [free.id]);
    await sourceRow('rce', 'rce-8104', { rceId: 'rce-8104', name: 'Rijks' });
    expect((await resolve('rce', 'rce-8104', { action: 'museum', museum: free.id })).status).toBe(200);
    expect(await api.count("SELECT count(*) AS n FROM museum WHERE id = $1 AND rce_id = 'rce-8104'", [free.id])).toBe(
      1,
    );
    await sourceRow('rce', 'rce-8105', { rceId: 'rce-8105', name: 'Rijks twee' });
    const clash = await resolve('rce', 'rce-8105', { action: 'museum', museum: free.id });
    expect([clash.status, clash.body]).toEqual([409, { error: 'conflict', fields: ['rce_conflict'] }]);
  });

  it('new: makes a museum from the payload with a unique slug, queues the recompute, links the row', async () => {
    await sourceRow('wikidata', 'Q8106', wikidata('Q8106', 'Een Nieuw Museum'));
    const museums = await api.count('SELECT count(*) AS n FROM museum');
    const r = await resolve('wikidata', 'Q8106', { action: 'new' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ outcome: 'created', slug: 'een-nieuw-museum' });
    expect(await api.count('SELECT count(*) AS n FROM museum')).toBe(museums + 1);
    expect(
      await api.count("SELECT count(*) AS n FROM museum WHERE wikidata_qid = 'Q8106' AND slug = 'een-nieuw-museum'"),
    ).toBe(1);
    expect(await rowState('wikidata', 'Q8106')).toMatchObject({ match_state: 'matched' });
    expect((await audits()).at(-1)?.detail).toEqual({ source: 'wikidata', external_id: 'Q8106', action: 'new' });
  });

  it('refuses what the CLI refuses with a fixed code, and writes nothing', async () => {
    const audit = await totalAudit();
    const absent = await resolve('wikidata', 'Q8999', { action: 'ignore' });
    expect([absent.status, absent.body]).toEqual([404, { error: 'not_found' }]);
    await sourceRow('wikidata', 'Q8108', wikidata('Q8108', 'Slecht'));
    await api.p.admin.query(
      `UPDATE museum_source_row SET payload = '{"qid":"Q8108"}'::jsonb WHERE external_id = 'Q8108'`,
    );
    const bad = await resolve('wikidata', 'Q8108', { action: 'new' });
    expect([bad.status, bad.body]).toEqual([422, { error: 'invalid', fields: ['bad_payload'] }]);
    const gone = await resolve('wikidata', 'Q8101', { action: 'ignore' });
    expect([gone.status, gone.body]).toEqual([409, { error: 'conflict', fields: ['not_queued'] }]);
    const unknown = await resolve('wikidata', 'Q8108', { action: 'museum', museum: randomUUID() });
    expect(unknown.status).toBe(404);
    expect(await rowState('wikidata', 'Q8108')).toMatchObject({ match_state: 'new' });
    expect(await totalAudit()).toBe(audit);
  });

  it('refuses a key or a body that is not ours (400) and a moderator (403) before anything runs', async () => {
    const audit = await totalAudit();
    for (const [source, id] of [
      ['other', 'Q1'],
      ['wikidata', 'q1'],
      ['wikidata', 'Q0'],
      ['rce', "x'y"],
      ['rce', 'a/b'],
    ] as const) {
      expect((await resolve(source, id, { action: 'ignore' })).status, `${source}:${id}`).toBe(400);
    }
    for (const body of [
      {},
      { action: 'museum' },
      { action: 'new', museum: randomUUID() },
      { action: 'delete' },
      undefined,
    ]) {
      expect((await resolve('wikidata', 'Q8002', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await mod.call('POST', '/api/admin/source-rows/wikidata/Q8002/match', { action: 'ignore' })).status).toBe(
      403,
    );
    expect(await rowState('wikidata', 'Q8002')).toMatchObject({ match_state: 'new' });
    expect(await totalAudit()).toBe(audit);
  });
});
