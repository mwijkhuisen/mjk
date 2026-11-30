import { AdminQueueSummary } from '@mjk/contracts';
import { m } from '../../paraglide/messages.js';
import { AdminLink } from '../Layout.tsx';
import type { AdminRoute } from '../router.ts';
import type { ScreenProps } from './index.ts';
import { ageText, Loaded, useLoad } from './lib.tsx';

// The summary (E5): what waits, how long the oldest has waited, and where to go.

export function QueueView({ summary: s }: { summary: AdminQueueSummary }) {
  const row = (to: AdminRoute, label: string, count: number, oldest: number | null, extra?: string) => (
    <li key={to.page}>
      <AdminLink to={to}>{label}</AdminLink>: {m.admin_queue_count({ n: String(count) })}
      {extra === undefined ? null : ` · ${extra}`}
      {oldest === null ? null : ` · ${m.admin_queue_oldest({ age: ageText(oldest) })}`}
    </li>
  );
  return (
    <ul className="stack">
      {row({ page: 'photos' }, m.admin_nav_photos(), s.photos.count, s.photos.oldest_age_s)}
      {row(
        { page: 'notices' },
        m.admin_nav_notices(),
        s.notices.count,
        s.notices.oldest_age_s,
        s.notices.urgent > 0 ? m.admin_queue_urgent({ n: String(s.notices.urgent) }) : undefined,
      )}
      {s.appeals === null ? null : row({ page: 'appeals' }, m.admin_nav_appeals(), s.appeals.count, null)}
    </ul>
  );
}

export function QueueScreen(_: ScreenProps) {
  const load = useLoad('/api/admin/queue', AdminQueueSummary);
  return (
    <>
      <h1>{m.admin_nav_queue()}</h1>
      <Loaded load={load}>{(s) => <QueueView summary={s} />}</Loaded>
    </>
  );
}
