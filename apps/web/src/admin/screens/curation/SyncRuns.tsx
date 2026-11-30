import { type AdminSyncRun, AdminSyncRunDetail, AdminSyncRunList } from '@mjk/contracts';
import { m } from '../../../paraglide/messages.js';
import { AdminLink } from '../../Layout.tsx';
import type { ScreenProps } from '../index.ts';
import { Loaded, useLoad, when } from '../lib.tsx';
import { ChangeValues } from './Changes.tsx';
import { fieldLabel, OUTCOME } from './labels.ts';

// Sync runs (K6; admins): the last runs, and one run with the changes it left pending. Counts and codes only.

const MODE = { seed: m.admin_cur_mode_seed, sync: m.admin_cur_mode_sync } as const;

export function RunLine({ run }: { run: AdminSyncRun }) {
  return (
    <>
      {MODE[run.mode]()} · {when(run.started_at)} ·{' '}
      {run.outcome === null ? m.admin_cur_running() : OUTCOME[run.outcome]()}
      {run.code === null ? null : ` (${run.code})`}
    </>
  );
}

export function RunsView({ runs }: { runs: readonly AdminSyncRun[] }) {
  if (runs.length === 0) return <p>{m.admin_cur_runs_empty()}</p>;
  return (
    <ul className="stack">
      {runs.map((r) => (
        <li key={r.id}>
          <AdminLink to={{ page: 'sync', id: r.id }}>
            <RunLine run={r} />
          </AdminLink>
        </li>
      ))}
    </ul>
  );
}

export function RunView({ run }: { run: AdminSyncRunDetail }) {
  return (
    <div className="stack">
      <p>
        <RunLine run={run} />
      </p>
      <p className="muted">
        {m.admin_cur_rows({ wikidata: String(run.wikidata_rows ?? 0), rce: String(run.rce_rows ?? 0) })}
        {run.accept_drop === null ? null : ` · ${m.admin_cur_accept_drop({ source: run.accept_drop })}`}
        {run.accept_changes ? ` · ${m.admin_cur_accept_changes()}` : null}
      </p>
      <ul>
        {Object.entries(run.counts).map(([k, v]) => (
          <li key={k}>
            {k}: {typeof v === 'number' ? String(v) : JSON.stringify(v)}
          </li>
        ))}
      </ul>
      <h2>{m.admin_cur_run_changes()}</h2>
      {run.changes.length === 0 ? (
        <p>{m.admin_cur_changes_empty()}</p>
      ) : (
        <ul className="stack">
          {run.changes.map((c) => (
            <li key={c.id}>
              <AdminLink to={{ page: 'museum', id: c.museum_id }}>{c.museum_name}</AdminLink> · {fieldLabel(c.field)}
              <ChangeValues item={c} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SyncsScreen(_: ScreenProps) {
  const load = useLoad('/api/admin/sync-runs', AdminSyncRunList);
  return (
    <>
      <h1>{m.admin_cur_nav_syncs()}</h1>
      <Loaded load={load}>{(d) => <RunsView runs={d.items} />}</Loaded>
    </>
  );
}

export function SyncScreen({ route }: ScreenProps) {
  const id = route.page === 'sync' ? route.id : '';
  const load = useLoad(`/api/admin/sync-runs/${id}`, AdminSyncRunDetail);
  return (
    <>
      <h1>{m.admin_cur_h_sync()}</h1>
      <Loaded load={load}>{(run) => <RunView run={run} />}</Loaded>
    </>
  );
}
