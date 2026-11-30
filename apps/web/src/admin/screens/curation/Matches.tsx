import { type AdminMatchItem, AdminMatchList, type AdminMatchResolve } from '@mjk/contracts';
import { useState } from 'react';
import { sendJson } from '../../../lib/api.ts';
import { m } from '../../../paraglide/messages.js';
import { AdminLink } from '../../Layout.tsx';
import type { ScreenProps } from '../index.ts';
import { ErrorLine, type Fail, Paged, useDo, usePaged, when } from '../lib.tsx';
import { REASON, SOURCE } from './labels.ts';

// The match queue (K6; admins): a source row that matched no museum. Link it to a candidate, make a new museum or
// ignore it. The payload's name and place and the candidates' names are text nodes.

export function MatchCard({
  item,
  done,
  busy,
  fail,
  onResolve,
}: {
  item: AdminMatchItem;
  done: boolean;
  busy: boolean;
  fail: Fail | null;
  onResolve: (body: AdminMatchResolve) => void;
}) {
  const [replace, setReplace] = useState(false);
  return (
    <article className="stack">
      <p>
        {SOURCE[item.source]()} · {item.external_id}
        {item.reason === null ? null : ` · ${REASON[item.reason]()}`}
      </p>
      <p>
        {item.name ?? m.admin_cur_none()}
        {item.place === null ? null : <> · {item.place}</>}
      </p>
      <p className="muted">{when(item.fetched_at)}</p>
      {done ? (
        <p role="status">{m.admin_cur_resolved()}</p>
      ) : (
        <>
          {item.candidates.length === 0 ? <p>{m.admin_cur_no_candidates()}</p> : null}
          {item.candidates.length === 0 ? null : (
            <label className="cluster">
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />{' '}
              {m.admin_cur_replace_qid()}
            </label>
          )}
          <ul className="stack">
            {item.candidates.map((c) => (
              <li key={c.id} className="cluster">
                <AdminLink to={{ page: 'museum', id: c.id }}>{c.name}</AdminLink>
                {c.place === null ? null : <> · {c.place}</>}
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    onResolve({ action: 'museum', museum: c.id, ...(replace ? { replace_qid: true } : {}) })
                  }
                >
                  {m.admin_cur_link()}
                </button>
              </li>
            ))}
          </ul>
          <ErrorLine fail={fail} />
          <p className="cluster">
            <button type="button" className="button" disabled={busy} onClick={() => onResolve({ action: 'new' })}>
              {m.admin_cur_new_museum()}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => onResolve({ action: 'ignore' })}>
              {m.admin_cur_ignore()}
            </button>
          </p>
        </>
      )}
    </article>
  );
}

function Item({ item }: { item: AdminMatchItem }) {
  const [done, setDone] = useState(false);
  const { busy, fail, run } = useDo();
  const resolve = (body: AdminMatchResolve) =>
    void run(() =>
      sendJson('POST', `/api/admin/source-rows/${item.source}/${encodeURIComponent(item.external_id)}/match`, body),
    ).then((ok) => ok && setDone(true));
  return <MatchCard item={item} done={done} busy={busy} fail={fail} onResolve={resolve} />;
}

export function MatchesScreen(_: ScreenProps) {
  const paged = usePaged('/api/admin/source-rows', AdminMatchList, (p) => p.next_cursor, 'cursor');
  return (
    <>
      <h1>{m.admin_cur_nav_matches()}</h1>
      <Paged paged={paged} empty={m.admin_cur_matches_empty()}>
        <div className="stack">
          {paged.items.map((item) => (
            <Item key={`${item.source}/${item.external_id}`} item={item} />
          ))}
        </div>
      </Paged>
    </>
  );
}
