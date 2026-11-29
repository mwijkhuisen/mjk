import { AdminAppealList, type AdminAppealListItem } from '@mjk/contracts';
import { useState } from 'react';
import { TARGET } from '../../components/moderation/labels.ts';
import { sendJson } from '../../lib/api.ts';
import { m } from '../../paraglide/messages.js';
import { AdminLink } from '../Layout.tsx';
import type { ScreenProps } from './index.ts';
import { ACTION_LABEL, CATEGORY, ErrorLine, Paged, useDo, usePaged, when } from './lib.tsx';
import { StateTabs } from './Notices.tsx';

// Appeals (E5, DSA art. 20; admins): what was contested, the explanation, then grant or deny.

const DECISION = { appeal_granted: m.admin_appeal_granted, appeal_denied: m.admin_appeal_denied } as const;

/** What the appeal contests: an action (type and target) or a notice (its category). */
function Original({ item }: { item: AdminAppealListItem }) {
  const o = item.original;
  if (o === null) return <p className="muted">{m.admin_appeal_original_gone()}</p>;
  if ('category' in o)
    return (
      <p>
        {m.admin_appeal_of_notice()} <AdminLink to={{ page: 'notice', id: o.id }}>{CATEGORY[o.category]()}</AdminLink>
      </p>
    );
  return (
    <p>
      {m.mod_action_line({ type: ACTION_LABEL[o.type](), target: TARGET[o.target_kind]() })} · {when(o.created_at)}
    </p>
  );
}

export function AppealCard({ item, onDone }: { item: AdminAppealListItem; onDone: () => void }) {
  const { busy, fail, run } = useDo();
  const decide = (decision: 'appeal_granted' | 'appeal_denied') =>
    void run(() => sendJson('POST', `/api/admin/appeals/${item.id}/decision`, { decision })).then(
      (ok) => ok && onDone(),
    );
  return (
    <article className="stack">
      <p>{when(item.received_at)}</p>
      <Original item={item} />
      <p className="review-body" dir="auto">
        {item.explanation}
      </p>
      {item.decision === null ? (
        <>
          <ErrorLine fail={fail} />
          <p className="cluster">
            <button type="button" className="button" disabled={busy} onClick={() => decide('appeal_granted')}>
              {m.admin_appeal_grant()}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => decide('appeal_denied')}>
              {m.admin_appeal_deny()}
            </button>
          </p>
        </>
      ) : (
        <p role="status">{DECISION[item.decision]()}</p>
      )}
    </article>
  );
}

export function AppealsScreen(_: ScreenProps) {
  const [state, setState] = useState<'open' | 'decided'>('open');
  const paged = usePaged(`/api/admin/appeals?state=${state}`, AdminAppealList, (p) => p.next_cursor, 'cursor');
  return (
    <>
      <h1>{m.admin_nav_appeals()}</h1>
      <StateTabs value={state} onChange={setState} />
      <Paged paged={paged} empty={m.admin_appeals_empty()}>
        <div className="stack">
          {paged.items.map((item) => (
            <AppealCard key={item.id} item={item} onDone={paged.reset} />
          ))}
        </div>
      </Paged>
    </>
  );
}
