import { AdminStatus, SYNC_MAX_AGE_DAYS } from '@mjk/contracts';
import type { ReactNode } from 'react';
import { m } from '../../../paraglide/messages.js';
import { RunLine } from '../curation/SyncRuns.tsx';
import type { ScreenProps } from '../index.ts';
import { ageText, Loaded, useLoad, when } from '../lib.tsx';

// The status panel (K5, K6; staff): codes and counts only. Whatever needs attention carries the class
// `status--attention` and the fixed word "Aandacht", never a colour alone.

/** A backup older than this, or a drill older than the second (the drill is monthly: a month and two weeks of slack), needs attention. */
export const BACKUP_STALE_S = 36 * 3_600;
export const DRILL_STALE_S = 45 * 86_400;

type Mark = AdminStatus['backup'];

const ageOf = (iso: string, now: number) => Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));

export const backupNeedsAttention = (b: Mark, now: number): boolean =>
  !b.known || b.result !== 'ok' || ageOf(b.at, now) > BACKUP_STALE_S;
export const drillNeedsAttention = (d: Mark, now: number): boolean =>
  !d.known || d.result !== 'ok' || ageOf(d.at, now) > DRILL_STALE_S;

/** The worker's own rule: no applied sync finished within SYNC_MAX_AGE_DAYS (its ping is red then). */
export const syncNeedsAttention = (runs: AdminStatus['sync_runs'], now: number): boolean =>
  !runs.some(
    (r) => r.outcome === 'applied' && r.finished_at !== null && ageOf(r.finished_at, now) < SYNC_MAX_AGE_DAYS * 86_400,
  ) ||
  runs[0]?.outcome === 'failed' ||
  runs[0]?.outcome === 'refused';

/** An unset cap is mail unconfigured: the worker sends nothing, so it is never OK. */
export const mailNeedsAttention = (mail: AdminStatus['mail']): boolean => mail.cap === null || mail.near;

function Row({ label, attention, children }: { label: string; attention: boolean; children: ReactNode }) {
  return (
    <li className={attention ? 'status--attention' : 'status--ok'}>
      <strong>{attention ? m.admin_status_attention() : m.admin_status_ok()}</strong> · {label}: {children}
    </li>
  );
}

function MarkText({ mark, now }: { mark: Mark; now: number }) {
  if (!mark.known) return <>{m.admin_status_unknown()}</>;
  return (
    <>
      {when(mark.at)} ({ageText(ageOf(mark.at, now))}) · {mark.result}
    </>
  );
}

export function StatusView({ status: s, now }: { status: AdminStatus; now: number }) {
  const failed = s.failed.reduce((n, f) => n + f.count, 0);
  const lastRun = s.sync_runs[0];
  const q = s.queues;
  const age = (v: number | null) => (v === null ? m.admin_status_empty() : ageText(v));
  return (
    <div className="stack">
      <ul className="stack">
        <Row label={m.admin_status_backup()} attention={backupNeedsAttention(s.backup, now)}>
          <MarkText mark={s.backup} now={now} />
        </Row>
        <Row label={m.admin_status_drill()} attention={drillNeedsAttention(s.drill, now)}>
          <MarkText mark={s.drill} now={now} />
        </Row>
        <Row label={m.admin_status_disk()} attention={!s.disk.known || s.disk.under_guard}>
          {s.disk.known
            ? `${m.admin_status_free({ pct: String(Math.round(s.disk.free_pct)) })} · ${when(s.disk.checked)}`
            : m.admin_status_unknown()}
        </Row>
        <Row label={m.admin_status_mail()} attention={mailNeedsAttention(s.mail)}>
          {s.mail.cap === null
            ? String(s.mail.count)
            : m.admin_status_mail_of({ count: String(s.mail.count), cap: String(s.mail.cap) })}
        </Row>
        <Row label={m.admin_status_failed()} attention={failed > 0}>
          {String(failed)}
        </Row>
        <Row label={m.admin_status_sync()} attention={syncNeedsAttention(s.sync_runs, now)}>
          {lastRun === undefined ? m.admin_status_unknown() : when(lastRun.started_at)}
        </Row>
      </ul>

      <h2>{m.admin_status_queues()}</h2>
      <ul>
        <li>
          {m.admin_nav_photos()}: {age(q.photos)}
        </li>
        <li>
          {m.admin_nav_notices()}: {age(q.notices)}
        </li>
        <li>
          {m.admin_cur_nav_changes()}: {age(q.changes)}
        </li>
        {q.matches === null ? null : (
          <li>
            {m.admin_cur_nav_matches()}: {age(q.matches)}
          </li>
        )}
      </ul>

      <h2>{m.admin_status_jobs()}</h2>
      {s.jobs.length === 0 ? (
        <p>{m.admin_status_empty()}</p>
      ) : (
        <ul>
          {s.jobs.map((j) => (
            <li key={`${j.kind}/${j.state}`}>
              {j.kind} · {j.state}: {j.count}
            </li>
          ))}
        </ul>
      )}
      {s.failed.length === 0 ? null : (
        <>
          <h2>{m.admin_status_failed()}</h2>
          <ul>
            {s.failed.map((f) => (
              <li key={`${f.kind}/${f.last_error ?? ''}`}>
                {f.kind} · {f.last_error ?? m.admin_status_unknown()}: {f.count}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>{m.admin_cur_nav_syncs()}</h2>
      {s.sync_runs.length === 0 ? (
        <p>{m.admin_status_empty()}</p>
      ) : (
        <ul>
          {s.sync_runs.map((r) => (
            <li key={r.id}>
              <RunLine run={r} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function StatusScreen(_: ScreenProps) {
  const load = useLoad('/api/admin/status', AdminStatus);
  return (
    <>
      <h1>{m.admin_status_nav()}</h1>
      <Loaded load={load}>{(s) => <StatusView status={s} now={Date.now()} />}</Loaded>
    </>
  );
}
