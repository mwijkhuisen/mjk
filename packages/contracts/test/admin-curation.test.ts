import { describe, expect, it } from 'vitest';
import {
  AdminChangeApply,
  AdminChangeItem,
  AdminChangeQuery,
  AdminListVersionCreate,
  AdminMatchResolve,
  AdminMuseumCreate,
  AdminMuseumPatch,
  AdminStatus,
  AdminSyncRunDetail,
} from '../src/index.ts';

type S = { safeParse: (v: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[] }[] } } };
const paths = (s: S, v: unknown) => {
  const r = s.safeParse(v);
  return r.success ? null : r.error?.issues.map((i) => i.path.join('.'));
};
const id = '0194f2c0-0000-7000-8000-000000000001';

describe('AdminMuseumPatch', () => {
  it('accepts any subset of the editable fields and pin changes', () => {
    expect(paths(AdminMuseumPatch, { hidden: true })).toBeNull();
    expect(
      paths(AdminMuseumPatch, {
        museumkaart_status: 'left',
        mk_since: '2020-01-01',
        mk_until: '2026-01-01',
        mk_last_verified_at: '2026-11-30T10:00:00Z',
        admission_adult_cents: null,
        price_verified_at: null,
        photo_policy: 'forbidden',
        closed_on: null,
        temp_closed: true,
        temp_closed_until: '2026-12-31',
      }),
    ).toBeNull();
    expect(paths(AdminMuseumPatch, { pinned_fields: { add: ['website'], remove: ['lat'] } })).toBeNull();
  });
  it('refuses an empty body, other keys and a bad value', () => {
    expect(paths(AdminMuseumPatch, {})).toEqual(['']);
    expect(paths(AdminMuseumPatch, { slug: 'x', hidden: true })).toEqual(['']);
    expect(paths(AdminMuseumPatch, { admission_adult_cents: 20001 })).toEqual(['admission_adult_cents']);
    expect(paths(AdminMuseumPatch, { photo_policy: 'x' })).toEqual(['photo_policy']);
    expect(paths(AdminMuseumPatch, { mk_since: '2020-1-1' })).toEqual(['mk_since']);
    expect(paths(AdminMuseumPatch, { hidden: 'yes' })).toEqual(['hidden']);
  });
  it('mirrors the museum CHECKs between keys', () => {
    expect(paths(AdminMuseumPatch, { mk_since: '2020-01-01', mk_until: '2019-12-31' })).toEqual(['mk_until']);
    expect(paths(AdminMuseumPatch, { museumkaart_status: 'left', mk_until: null })).toEqual(['mk_until']);
    expect(paths(AdminMuseumPatch, { temp_closed: false, temp_closed_until: '2026-12-31' })).toEqual([
      'temp_closed_until',
    ]);
    expect(paths(AdminMuseumPatch, { museumkaart_status: 'left' })).toBeNull();
  });
  it('refuses a field that cannot be pinned, an empty pin change and add plus remove of one field', () => {
    expect(paths(AdminMuseumPatch, { pinned_fields: { add: ['wikidata_qid'] } })).toEqual(['pinned_fields.add.0']);
    expect(paths(AdminMuseumPatch, { pinned_fields: {} })).toEqual(['pinned_fields']);
    expect(paths(AdminMuseumPatch, { pinned_fields: { add: ['lat'], remove: ['lat'] } })).toEqual(['pinned_fields']);
    expect(paths(AdminMuseumPatch, { pinned_fields: { add: [], x: 1 } })).toEqual(['pinned_fields']);
  });
});

describe('AdminMuseumCreate', () => {
  const ok = { name: 'Museum X', place: 'Gouda', municipality_code: 'GM0513', lat: 52, lon: 4.7 };
  it('accepts the minimum and the optional keys', () => {
    expect(paths(AdminMuseumCreate, ok)).toBeNull();
    expect(paths(AdminMuseumCreate, { ...ok, website: 'https://x.nl', categories: ['art'] })).toBeNull();
  });
  it('refuses a QID, a point outside NL_BOX and bad values', () => {
    expect(paths(AdminMuseumCreate, { ...ok, wikidata_qid: 'Q1' })).toEqual(['']);
    expect(paths(AdminMuseumCreate, { ...ok, lat: 50.6 })).toEqual(['lat']);
    expect(paths(AdminMuseumCreate, { ...ok, lon: 7.4 })).toEqual(['lon']);
    expect(paths(AdminMuseumCreate, { ...ok, municipality_code: 'GM12' })).toEqual(['municipality_code']);
    expect(paths(AdminMuseumCreate, { ...ok, name: '' })).toEqual(['name']);
    expect(paths(AdminMuseumCreate, { ...ok, name: 'x'.repeat(251) })).toEqual(['name']);
    expect(paths(AdminMuseumCreate, { ...ok, place: 'x'.repeat(101) })).toEqual(['place']);
    expect(paths(AdminMuseumCreate, { ...ok, website: 'http://x.nl' })).toEqual(['website']);
    expect(paths(AdminMuseumCreate, { ...ok, website: 'https://a@evil.example/' })).toEqual(['website']);
    expect(AdminMuseumCreate.parse({ ...ok, website: 'HTTPS://X.nl' }).website).toBe('https://x.nl/');
    expect(paths(AdminMuseumCreate, { ...ok, categories: ['x'] })).toEqual(['categories.0']);
    const { place: _p, ...no } = ok;
    expect(paths(AdminMuseumCreate, no)).toEqual(['place']);
  });
});

describe('AdminChangeItem and queries', () => {
  const item = {
    id,
    museum_id: id,
    museum_name: 'M',
    field: 'website',
    old: null,
    new: 'https://x.nl',
    origin: 'report',
    source: null,
    reporter_handle: 'jan_1',
    note: 'zie site',
    created_at: '2026-11-30T10:00:00Z',
    age_s: 5,
  };
  it('takes scalars, null and string arrays as old and new', () => {
    expect(paths(AdminChangeItem, item)).toBeNull();
    expect(paths(AdminChangeItem, { ...item, old: ['art'], new: 3 })).toBeNull();
    expect(paths(AdminChangeItem, { ...item, old: true })).toBeNull();
  });
  it('refuses an object, a number array, a bad origin and a missing key', () => {
    expect(paths(AdminChangeItem, { ...item, new: { a: 1 } })).toEqual(['new']);
    expect(paths(AdminChangeItem, { ...item, old: [1] })).toEqual(['old']);
    expect(paths(AdminChangeItem, { ...item, origin: 'user' })).toEqual(['origin']);
    expect(paths(AdminChangeItem, { ...item, reporter_handle: 'a@b.nl' })).toEqual(['reporter_handle']);
    const { note: _n, ...no } = item;
    expect(paths(AdminChangeItem, no)).toEqual(['note']);
  });
  it('parses the list query from strings', () => {
    expect(AdminChangeQuery.parse({ origin: 'report' })).toEqual({ origin: 'report', limit: 20 });
    expect(paths(AdminChangeQuery, { origin: 'x' })).toEqual(['origin']);
    expect(paths(AdminChangeQuery, { limit: '0' })).toEqual(['limit']);
  });
});

describe('AdminChangeApply', () => {
  it('takes nothing, a choice or close with a date', () => {
    expect(paths(AdminChangeApply, {})).toBeNull();
    expect(paths(AdminChangeApply, { choice: 'keep' })).toBeNull();
    expect(paths(AdminChangeApply, { choice: 'hide' })).toBeNull();
    expect(paths(AdminChangeApply, { choice: 'close', date: '2026-10-01' })).toBeNull();
  });
  it('refuses close without a date, a date without close, and bad values', () => {
    expect(paths(AdminChangeApply, { choice: 'close' })).toEqual(['date']);
    expect(paths(AdminChangeApply, { choice: 'keep', date: '2026-10-01' })).toEqual(['date']);
    expect(paths(AdminChangeApply, { date: '2026-10-01' })).toEqual(['date']);
    expect(paths(AdminChangeApply, { choice: 'delete' })).toEqual(['choice']);
    expect(paths(AdminChangeApply, { choice: 'close', date: 'x' })).toEqual(['date']);
  });
});

describe('AdminMatchResolve', () => {
  it('takes a museum (with or without replacing its QID), new and ignore', () => {
    expect(paths(AdminMatchResolve, { action: 'museum', museum: id })).toBeNull();
    expect(paths(AdminMatchResolve, { action: 'museum', museum: id, replace_qid: true })).toBeNull();
    expect(paths(AdminMatchResolve, { action: 'new' })).toBeNull();
    expect(paths(AdminMatchResolve, { action: 'ignore' })).toBeNull();
  });
  it('refuses a missing or surplus museum and an unknown action', () => {
    expect(paths(AdminMatchResolve, { action: 'museum' })).toEqual(['museum']);
    expect(paths(AdminMatchResolve, { action: 'museum', museum: 'x' })).toEqual(['museum']);
    expect(paths(AdminMatchResolve, { action: 'replace_qid', museum: id })).toEqual(['action']);
    expect(paths(AdminMatchResolve, { action: 'new', museum: id })).toEqual(['']);
    expect(paths(AdminMatchResolve, { action: 'merge' })).toEqual(['action']);
  });
});

describe('AdminListVersionCreate', () => {
  it('takes an optional ISO date', () => {
    expect(paths(AdminListVersionCreate, {})).toBeNull();
    expect(paths(AdminListVersionCreate, { published_on: '2026-11-30' })).toBeNull();
    expect(paths(AdminListVersionCreate, { published_on: '30-11-2026' })).toEqual(['published_on']);
    expect(paths(AdminListVersionCreate, { n: 1 })).toEqual(['']);
  });
});

describe('AdminSyncRunDetail', () => {
  const run = {
    id: '12',
    mode: 'sync',
    started_at: '2026-11-30T02:00:00Z',
    finished_at: null,
    wikidata_rows: 1400,
    rce_rows: null,
    outcome: null,
    code: null,
    accept_drop: null,
    accept_changes: false,
    counts: { count_kept: 3, wikidata_ms: 812.5, mode: 'sync', dry_run: false, code: null },
    changes: [],
  };
  it('accepts a bigint id as a string and the flat counts the sync writes, nothing nested', () => {
    expect(paths(AdminSyncRunDetail, run)).toBeNull();
    expect(paths(AdminSyncRunDetail, { ...run, id: 12 })).toEqual(['id']);
    expect(paths(AdminSyncRunDetail, { ...run, code: 'Mass 1' })).toEqual(['code']);
    expect(paths(AdminSyncRunDetail, { ...run, counts: { matched: { id: 2 } } })).toEqual(['counts.matched']);
    expect(paths(AdminSyncRunDetail, { ...run, counts: { n: -1 } })).toEqual(['counts.n']);
    expect(paths(AdminSyncRunDetail, { ...run, counts: { s: '<b>' } })).toEqual(['counts.s']);
  });
});

describe('AdminStatus', () => {
  const status = {
    jobs: [{ kind: 'media_publish', state: 'queued', count: 2 }],
    failed: [{ kind: 'mail_send', last_error: 'mail_unconfigured', count: 1 }],
    sync_runs: [],
    backup: { known: true, at: '2026-11-30T03:00:00Z', result: 'ok' },
    drill: { known: false },
    disk: { known: true, free_pct: 41.5, checked: '2026-11-30T10:00:00Z', under_guard: false },
    queues: { photos: 1, notices: null, changes: 0, matches: null },
    mail: { count: 10, cap: 3000, near: false },
  };
  it('accepts known and unknown marks and a missing cap', () => {
    expect(paths(AdminStatus, status)).toBeNull();
    expect(
      paths(AdminStatus, { ...status, disk: { known: false }, mail: { count: 1, cap: null, near: false } }),
    ).toBeNull();
  });
  it('refuses free text where a code belongs, odd marks and extra keys', () => {
    expect(paths(AdminStatus, { ...status, backup: { known: true, at: 'x', result: 'ok' } })).toEqual(['backup.at']);
    expect(paths(AdminStatus, { ...status, backup: { known: false, at: '2026-11-30T03:00:00Z' } })).toEqual(['backup']);
    expect(paths(AdminStatus, { ...status, failed: [{ kind: 'x', last_error: 'bad error 7', count: 1 }] })).toEqual([
      'failed.0.last_error',
    ]);
    expect(paths(AdminStatus, { ...status, disk: { ...status.disk, free_pct: 101 } })).toEqual(['disk.free_pct']);
    expect(paths(AdminStatus, { ...status, path: '/srv' })).toEqual(['']);
  });
});
