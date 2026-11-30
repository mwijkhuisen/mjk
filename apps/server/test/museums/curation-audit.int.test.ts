import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readCsv, writeCsv } from '../../src/museums/csv.ts';
import { type Harness, openHarness } from '../admin/harness.ts';

// P3c PR 3 (K3): every curation command writes exactly one audit_log row of codes and counts through the one code
// path the admin routes share, with the CLI's actor (kind admin, no id); a refusal and a dry run write none; the
// change an admin decides carries no `decided_by` (the CLI has no user) and a published list no `published_by`.

let h: Harness;
let owner: pg.Client;
let ids: string[];

beforeAll(async () => {
  h = await openHarness();
  owner = new pg.Client({ connectionString: h.db.urls.admin });
  await owner.connect();
  ids = await h.seed([
    { slug: 'a-museum', name: 'A Museum', qid: 'Q101', place: 'Leiden' },
    { slug: 'b-museum', name: 'B Museum', qid: 'Q102', place: 'Delft' },
  ]);
});
afterAll(async () => {
  await owner?.end();
  await h?.close();
});

type Audit = {
  actor_id: string | null;
  actor_kind: string;
  action: string;
  target_kind: string | null;
  target_id: string | null;
  detail: Record<string, unknown>;
};
const audits = async (): Promise<Audit[]> =>
  (
    await owner.query<Audit>(
      'SELECT actor_id, actor_kind, action, target_kind, target_id, detail FROM audit_log ORDER BY id',
    )
  ).rows;
/** The rows one command added. */
async function added(run: () => Promise<{ code: number }>): Promise<{ code: number; rows: Audit[] }> {
  const before = (await audits()).length;
  const { code } = await run();
  return { code, rows: (await audits()).slice(before) };
}
const CLI = { actor_id: null, actor_kind: 'admin' };

describe('one audit row per command', () => {
  it('museum flag', async () => {
    const r = await added(() => h.admin('museum', 'flag', 'Q101', 'participating'));
    expect(r.code).toBe(0);
    expect(r.rows).toEqual([
      {
        ...CLI,
        action: 'museum.flag',
        target_kind: 'museum',
        target_id: ids[0],
        detail: { status: 'participating', changed: 2 },
      },
    ]);
  });

  it('museum price, also when nothing changes', async () => {
    const first = await added(() => h.admin('museum', 'price', 'Q101', '1500'));
    expect(first.rows).toEqual([
      { ...CLI, action: 'museum.price', target_kind: 'museum', target_id: ids[0], detail: { changed: 2 } },
    ]);
    const again = await added(() => h.admin('museum', 'price', 'Q101', '1500', '--verified', '2026-01-01'));
    expect(again.rows.map((a) => a.action)).toEqual(['museum.price']);
  });

  it('museum pin and unpin', async () => {
    const pin = await added(() => h.admin('museum', 'pin', 'Q101', 'website'));
    expect(pin.rows).toEqual([
      {
        ...CLI,
        action: 'museum.pin',
        target_kind: 'museum',
        target_id: ids[0],
        detail: { unpin: false, changed: true },
      },
    ]);
    const same = await added(() => h.admin('museum', 'pin', 'Q101', 'website'));
    expect(same.rows[0]?.detail).toEqual({ unpin: false, changed: false });
    const unpin = await added(() => h.admin('museum', 'pin', 'Q101', 'website', '--unpin'));
    expect(unpin.rows[0]?.detail).toEqual({ unpin: true, changed: true });
  });

  it('museum slug', async () => {
    const r = await added(() => h.admin('museum', 'slug', 'Q102', 'b-museum-delft'));
    expect(r.rows).toEqual([
      { ...CLI, action: 'museum.slug', target_kind: 'museum', target_id: ids[1], detail: { changed: true } },
    ]);
  });

  it('museum import: one row with the counts; a dry run and a refused file write none', async () => {
    expect((await h.admin('museum', 'export', '--csv', 'm.csv')).code).toBe(0);
    const parsed = readCsv(h.files.get('m.csv') as string);
    if (!parsed.ok) throw new Error('unreadable export');
    const rows = parsed.rows;
    const col = (name: string) => (rows[0] as string[]).indexOf(name);
    const row = rows.find((r) => r[col('slug')] === 'a-museum-leiden' || r[col('slug')] === 'a-museum') as string[];
    row[col('photo_policy')] = 'no_flash';
    h.files.set('in.csv', writeCsv(rows));

    const dry = await added(() => h.admin('museum', 'import', '--csv', 'in.csv', '--dry-run'));
    expect(dry).toEqual({ code: 0, rows: [] });
    const real = await added(() => h.admin('museum', 'import', '--csv', 'in.csv'));
    expect(real.rows).toEqual([
      { ...CLI, action: 'museum.import', target_kind: null, target_id: null, detail: { rows: 2, changed_rows: 1 } },
    ]);

    row[col('mk_until')] = 'not-a-date';
    h.files.set('bad.csv', writeCsv(rows));
    const refused = await added(() => h.admin('museum', 'import', '--csv', 'bad.csv'));
    expect(refused).toEqual({ code: 65, rows: [] });
  });

  it('list publish sets no published_by (the CLI has no user) and writes list.publish with N', async () => {
    const r = await added(() => h.admin('list', 'publish', '--date', '2026-11-01'));
    expect(r.code).toBe(0);
    const v = (
      await owner.query<{ id: string; published_by: string | null }>(
        "SELECT id, published_by FROM mk_list_version WHERE published_on = '2026-11-01'",
      )
    ).rows[0] as { id: string; published_by: string | null };
    expect(v.published_by).toBeNull();
    expect(r.rows).toEqual([
      { ...CLI, action: 'list.publish', target_kind: 'mk_list_version', target_id: v.id, detail: { n: 1 } },
    ]);
    // A refusal (the same date) writes nothing.
    expect(await added(() => h.admin('list', 'publish', '--date', '2026-11-01'))).toEqual({ code: 65, rows: [] });
  });

  it('change apply and reject: one row each, decided_by stays null', async () => {
    const make = async (field: string, value: string) =>
      (
        await owner.query<{ id: string }>(
          `INSERT INTO museum_change (museum_id, field, old, new, origin, state)
           VALUES ($1, $2, '"x"'::jsonb, $3::jsonb, 'sync', 'pending') RETURNING id`,
          [ids[0], field, JSON.stringify(value)],
        )
      ).rows[0]?.id as string;
    const apply = await make('name_en', 'A Museum EN');
    const reject = await make('description_en', 'Text');
    const a = await added(() => h.admin('change', 'apply', apply));
    expect(a.rows).toEqual([
      {
        ...CLI,
        action: 'museum_change.apply',
        target_kind: 'museum_change',
        target_id: apply,
        detail: { field: 'name_en', origin: 'sync' },
      },
    ]);
    const r = await added(() => h.admin('change', 'reject', reject));
    expect(r.rows).toEqual([
      {
        ...CLI,
        action: 'museum_change.reject',
        target_kind: 'museum_change',
        target_id: reject,
        detail: { field: 'description_en', origin: 'sync' },
      },
    ]);
    const states = (
      await owner.query<{ state: string; decided_by: string | null; decided_at: Date | null }>(
        'SELECT state, decided_by, decided_at FROM museum_change WHERE id = ANY($1::uuid[]) ORDER BY state',
        [[apply, reject]],
      )
    ).rows;
    expect(states.map((s) => [s.state, s.decided_by, s.decided_at !== null])).toEqual([
      ['applied', null, true],
      ['rejected', null, true],
    ]);
    // Deciding it again is refused and writes nothing.
    expect(await added(() => h.admin('change', 'apply', apply))).toEqual({ code: 65, rows: [] });
  });

  it('match resolve: one row naming the source row and the action, no museum value', async () => {
    const run = (await owner.query<{ id: string }>("INSERT INTO museum_sync_run (mode) VALUES ('sync') RETURNING id"))
      .rows[0] as { id: string };
    await owner.query(
      `INSERT INTO museum_source_row (source, external_id, payload, hash, run_id, match_state, match_reason)
       VALUES ('wikidata', 'Q9001', '{"name":"Nieuw"}'::jsonb, repeat('a', 64), $1, 'new', 'no_candidate')`,
      [run.id],
    );
    const r = await added(() => h.admin('match', 'resolve', 'wikidata:Q9001', '--ignore'));
    expect(r.rows).toEqual([
      {
        ...CLI,
        action: 'source_row.match',
        target_kind: 'museum_source_row',
        target_id: null,
        detail: { source: 'wikidata', external_id: 'Q9001', action: 'ignore' },
      },
    ]);
    expect(await added(() => h.admin('match', 'resolve', 'wikidata:Q9001', '--ignore'))).toEqual({
      code: 65,
      rows: [],
    });
  });

  it('a refused command writes no row and changes nothing', async () => {
    const snapshot = async () => (await owner.query('SELECT * FROM museum ORDER BY slug')).rows;
    const before = await snapshot();
    for (const argv of [
      ['museum', 'flag', 'Q101', 'bogus'],
      ['museum', 'flag', 'Q101', 'left'],
      ['museum', 'price', 'Q101', '99999'],
      ['museum', 'flag', 'Q99999', 'unknown'],
      ['museum', 'pin', 'Q101', 'museumkaart_status'],
      ['museum', 'slug', 'Q101', 'b-museum-delft'],
    ]) {
      const r = await added(() => h.admin(...argv));
      expect(r.code, argv.join(' ')).not.toBe(0);
      expect(r.rows, argv.join(' ')).toEqual([]);
    }
    expect(await snapshot()).toEqual(before);
  });

  it('no row holds a typed value: detail is codes and counts only', async () => {
    for (const a of await audits()) {
      for (const v of Object.values(a.detail)) expect(['number', 'boolean', 'string'].includes(typeof v)).toBe(true);
    }
    expect((await audits()).every((a) => a.actor_id === null && a.actor_kind === 'admin')).toBe(true);
  });
});
