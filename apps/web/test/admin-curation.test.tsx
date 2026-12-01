import type {
  AdminChangeItem,
  AdminListVersion,
  AdminMatchItem,
  AdminMuseumDetail,
  AdminStatus,
  AdminSyncRunDetail,
} from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { ChangeCard } from '../src/admin/screens/curation/Changes.tsx';
import { ListsView } from '../src/admin/screens/curation/Lists.tsx';
import { MatchCard } from '../src/admin/screens/curation/Matches.tsx';
import { MuseumView, patchOf } from '../src/admin/screens/curation/Museums.tsx';
import { RunsView, RunView } from '../src/admin/screens/curation/SyncRuns.tsx';
import { ErrorLine, failOf } from '../src/admin/screens/lib.tsx';
import {
  backupNeedsAttention,
  drillNeedsAttention,
  mailNeedsAttention,
  StatusView,
  syncNeedsAttention,
} from '../src/admin/screens/status/Status.tsx';
import { ApiError } from '../src/lib/api.ts';
import { setLocale } from '../src/paraglide/runtime.js';

// The curation and status screens' views (P3c PR 3, K6): user text stays text, admin-only data is not shown
// wrongly, and the status panel marks what needs attention with a word and a class. The views take their data as
// props, so they render without a network.

const ID = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5c';
const ID2 = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5d';
const EVIL = '<script>alert(1)</script>';
const ESCAPED = '&lt;script&gt;alert(1)&lt;/script&gt;';
const AT = '2026-11-29T10:00:00.000Z';
const NOW = Date.parse('2026-11-30T10:00:00.000Z');

beforeEach(() => setLocale('nl', { reload: false }));

const ok = (markup: string) => {
  expect(markup).not.toContain('<script');
  expect(markup).not.toContain('style=');
  expect(markup).not.toContain('dangerouslySetInnerHTML');
};
const noop = () => {};

const change = (over: Partial<AdminChangeItem> = {}): AdminChangeItem => ({
  id: ID,
  museum_id: ID2,
  museum_name: EVIL,
  field: 'website',
  old: null,
  new: EVIL,
  origin: 'report',
  source: null,
  reporter_handle: 'lid_1',
  note: EVIL,
  created_at: AT,
  age_s: 7_300,
  ...over,
});

const render = (c: AdminChangeItem, done: 'applied' | 'rejected' | null = null, admin = true) =>
  renderToStaticMarkup(
    <ChangeCard item={c} admin={admin} done={done} busy={false} fail={null} onApply={noop} onReject={noop} />,
  );

describe('the change queue', () => {
  it('shows the museum, the values, the reporter and the note as text', () => {
    const markup = render(change());
    ok(markup);
    expect(markup).toContain(ESCAPED);
    expect(markup).toContain('lid_1');
    expect(markup).toContain('Website');
    expect(markup).toContain(`href="/musea/${ID2}"`);
  });

  it('links the museum for an admin only: a moderator sees its name as text', () => {
    const markup = render(change(), null, false);
    expect(markup).not.toContain('href=');
    expect(markup).toContain(ESCAPED);
  });

  it("shows a website's parsed host beside it, as text", () => {
    const markup = render(
      change({ old: 'https://museum.example/', new: 'https://evil.example/museum.example', note: null }),
    );
    expect(markup).toContain('https://evil.example/museum.example<span class="muted"> (evil.example)</span>');
    expect(markup).toContain('(museum.example)');
    expect(render(change({ note: null }))).not.toContain('class="muted"> (');
  });

  it('names a sync change by its source and offers the presence choice only for presence', () => {
    const sync = render(change({ origin: 'sync', source: 'wikidata', reporter_handle: null, note: null }));
    expect(sync).toContain('Wikidata');
    expect(sync).not.toContain('<select');
    const presence = render(
      change({ field: 'presence', old: 'present', new: 'absent', reporter_handle: null, note: null }),
    );
    expect(presence).toContain('<select');
    expect(presence).toContain('Sluiten op datum');
  });

  it('shows prices in euros and booleans as words', () => {
    expect(render(change({ field: 'admission_adult_cents', old: 1250, new: 0, note: null }))).toContain('€ 12,50');
    expect(render(change({ field: 'temp_closed', old: false, new: true, note: null }))).toContain('ja');
  });

  it('replaces the buttons with the outcome once decided', () => {
    const markup = render(change(), 'applied');
    expect(markup).toContain('Toegepast.');
    expect(markup).not.toContain('<button');
  });
});

describe('a refusal', () => {
  it("shows the fixed line, then the api's codes as text", () => {
    const fail = failOf(new ApiError(422, 'invalid', ['list_in_future'], null));
    const markup = renderToStaticMarkup(<ErrorLine fail={fail} />);
    expect(markup).toContain('(list_in_future)</p>');
    expect(renderToStaticMarkup(<ErrorLine fail={failOf(new ApiError(409, 'conflict', [], null))} />)).not.toContain(
      '(',
    );
  });
});

const detail = (over: Partial<AdminMuseumDetail> = {}): AdminMuseumDetail => ({
  id: ID,
  slug: 'rijksmuseum',
  name: EVIL,
  place: EVIL,
  wikidata_qid: null,
  museumkaart_status: 'participating',
  hidden: false,
  rce_id: null,
  municipality_code: 'GM0363',
  website: null,
  lat: 52.36,
  lon: 4.88,
  categories: ['art'],
  mk_since: '2020-01-01',
  mk_until: null,
  mk_last_verified_at: AT,
  admission_adult_cents: 2200,
  price_verified_at: AT,
  photo_policy: 'allowed',
  closed_on: null,
  temp_closed: false,
  temp_closed_until: null,
  pinned_fields: ['website'],
  review_count: 3,
  pending_changes: 1,
  ...over,
});

describe('the museum screen', () => {
  it('renders the form, the pins and the place as text', () => {
    const markup = renderToStaticMarkup(<MuseumView detail={detail()} onChanged={noop} />);
    ok(markup);
    expect(markup).toContain(ESCAPED);
    expect(markup).toContain('Vastgezette velden');
    expect(markup).toContain('href="/wijzigingen"');
  });

  it('sends only what changed', () => {
    const d = detail();
    const same = {
      status: 'participating',
      since: '2020-01-01',
      until: '',
      cents: '2200',
      policy: 'allowed',
      closedOn: '',
      tempClosed: false,
      tempUntil: '',
      hidden: false,
    };
    expect(patchOf(d, same)).toEqual({});
    expect(patchOf(d, { ...same, status: 'left', until: '2026-11-01', cents: '', hidden: true })).toEqual({
      museumkaart_status: 'left',
      mk_until: '2026-11-01',
      admission_adult_cents: null,
      hidden: true,
    });
  });
});

const run = (over: Partial<AdminSyncRunDetail> = {}): AdminSyncRunDetail => ({
  id: '12',
  mode: 'sync',
  started_at: AT,
  finished_at: AT,
  wikidata_rows: 1400,
  rce_rows: 1300,
  outcome: 'refused',
  code: 'mass_change',
  accept_drop: null,
  accept_changes: false,
  counts: { changed: 150, mode: 'sync', dry_run: false, code: null },
  changes: [change({ origin: 'sync', source: 'rce', reporter_handle: null, note: null })],
  ...over,
});

describe('the sync runs', () => {
  it('lists runs with their outcome and links to the run', () => {
    const markup = renderToStaticMarkup(<RunsView runs={[run()]} />);
    expect(markup).toContain('href="/synchronisaties/12"');
    expect(markup).toContain('geweigerd (mass_change)');
    expect(renderToStaticMarkup(<RunsView runs={[]} />)).toContain('Nog geen synchronisaties.');
  });

  it('shows a run with its counts and pending changes as text', () => {
    const markup = renderToStaticMarkup(<RunView run={run({ outcome: null, code: null })} />);
    ok(markup);
    expect(markup).toContain('loopt nog');
    expect(markup).toContain('changed: 150');
    expect(markup).toContain(ESCAPED);
  });
});

const match = (over: Partial<AdminMatchItem> = {}): AdminMatchItem => ({
  source: 'wikidata',
  external_id: 'Q42',
  reason: 'ambiguous',
  name: EVIL,
  place: EVIL,
  fetched_at: AT,
  candidates: [{ id: ID, slug: 'a', name: EVIL, place: EVIL }],
  ...over,
});

describe('the match queue', () => {
  it('shows the payload and the candidates as text with the three choices', () => {
    const markup = renderToStaticMarkup(
      <MatchCard item={match()} done={false} busy={false} fail={null} onResolve={noop} />,
    );
    ok(markup);
    expect(markup).toContain(ESCAPED);
    expect(markup).toContain('meerdere kandidaten');
    for (const label of ['Koppelen', 'Nieuw museum', 'Negeren']) expect(markup).toContain(label);
  });

  it('says so when there is no candidate, and closes when resolved', () => {
    const none = renderToStaticMarkup(
      <MatchCard item={match({ candidates: [] })} done={false} busy={false} fail={null} onResolve={noop} />,
    );
    expect(none).toContain('Geen kandidaten.');
    const done = renderToStaticMarkup(<MatchCard item={match()} done busy={false} fail={null} onResolve={noop} />);
    expect(done).toContain('Afgehandeld.');
    expect(done).not.toContain('<button');
  });
});

describe('the list versions', () => {
  it('shows N and who published, and the publish form', () => {
    const v: AdminListVersion = { id: ID, published_on: '2026-11-01', n: 512, published_by: 'beheer_1' };
    const markup = renderToStaticMarkup(<ListsView versions={[v]} onPublished={noop} />);
    expect(markup).toContain('512 musea');
    expect(markup).toContain('beheer_1');
    expect(markup).toContain('Nieuwe versie publiceren');
    expect(renderToStaticMarkup(<ListsView versions={[]} onPublished={noop} />)).toContain('Nog geen lijstversies.');
  });
});

const status = (over: Partial<AdminStatus> = {}): AdminStatus => ({
  jobs: [{ kind: 'museum_sync', state: 'done', count: 4 }],
  failed: [],
  sync_runs: [],
  backup: { known: true, at: '2026-11-30T03:00:00.000Z', result: 'ok' },
  drill: { known: true, at: '2026-11-15T12:00:00.000Z', result: 'ok' },
  disk: { known: true, free_pct: 61.4, checked: AT, under_guard: false },
  queues: { photos: 120, notices: null, changes: 4_000, matches: null },
  mail: { count: 10, cap: 3_000, near: false },
  ...over,
});

const view = (s: AdminStatus) => renderToStaticMarkup(<StatusView status={s} now={NOW} />);
const attention = (markup: string) => (markup.match(/status--attention/g) ?? []).length;

describe('the status panel', () => {
  it('marks nothing when all is well', () => {
    const markup = view(status({ sync_runs: [run()].map((r) => ({ ...r, outcome: 'applied', code: null })) }));
    ok(markup);
    expect(attention(markup)).toBe(0);
    expect(markup).toContain('In orde');
    expect(markup).not.toContain('Aandacht');
  });

  it('marks each trouble with a class and the word, not a colour alone', () => {
    const markup = view(
      status({
        backup: { known: true, at: '2026-11-27T03:00:00.000Z', result: 'ok' },
        drill: { known: false },
        disk: { known: true, free_pct: 4, checked: AT, under_guard: true },
        mail: { count: 2_500, cap: 3_000, near: true },
        failed: [{ kind: 'media_publish', last_error: 'store_unavailable', count: 2 }],
        sync_runs: [{ ...run(), outcome: 'failed', code: 'apply_failed' }],
      }),
    );
    expect(attention(markup)).toBe(6);
    expect((markup.match(/Aandacht/g) ?? []).length).toBe(6);
    expect(markup).toContain('store_unavailable');
    expect(markup).toContain('2500 van 3000');
  });

  it('judges the backup and the drill by result and age', () => {
    const at = (iso: string, result = 'ok') => ({ known: true as const, at: iso, result });
    expect(backupNeedsAttention(at('2026-11-30T03:00:00.000Z'), NOW)).toBe(false);
    expect(backupNeedsAttention(at('2026-11-30T03:00:00.000Z', 'failed'), NOW)).toBe(true);
    expect(backupNeedsAttention(at('2026-11-28T03:00:00.000Z'), NOW)).toBe(true);
    expect(backupNeedsAttention({ known: false }, NOW)).toBe(true);
    expect(drillNeedsAttention(at('2026-10-20T00:00:00.000Z'), NOW)).toBe(false);
    expect(drillNeedsAttention(at('2026-10-10T00:00:00.000Z'), NOW)).toBe(true);
  });

  it("judges the sync by the worker's threshold and an unset mail cap as unconfigured", () => {
    const applied = (finished: string) => ({
      ...run(),
      outcome: 'applied' as const,
      code: null,
      finished_at: finished,
    });
    // 7 days ago is fresh, 9 days ago (past SYNC_MAX_AGE_DAYS = 8) is stale, even as the newest run.
    expect(syncNeedsAttention([applied('2026-11-23T10:00:00.000Z')], NOW)).toBe(false);
    expect(syncNeedsAttention([applied('2026-11-21T10:00:00.000Z')], NOW)).toBe(true);
    expect(syncNeedsAttention([], NOW)).toBe(true);
    // A refused newest run over an older fresh one still needs attention.
    expect(syncNeedsAttention([run(), applied('2026-11-29T10:00:00.000Z')], NOW)).toBe(true);
    expect(mailNeedsAttention({ count: 0, cap: null, near: false })).toBe(true);
    expect(mailNeedsAttention({ count: 10, cap: 3_000, near: false })).toBe(false);
  });

  it('hides the match queue age from a moderator and shows an admin its own', () => {
    expect(view(status())).not.toContain('Koppelen:');
    expect(view(status({ queues: { photos: null, notices: null, changes: null, matches: 90 } }))).toContain(
      'Koppelen:',
    );
  });

  it('keeps the fixed codes as text and links no admin-only screen', () => {
    const markup = view(status({ sync_runs: [run()] }));
    expect(markup).not.toContain('href=');
  });
});
