import { AdminPosting } from '@mjk/contracts';
import { useState } from 'react';
import { sendJson } from '../../lib/api.ts';
import { m } from '../../paraglide/messages.js';
import type { ScreenProps } from './index.ts';
import { ErrorLine, Loaded, useDo, useLoad, when } from './lib.tsx';

// The posting pause (E5, Q11): the state, who changed it, and for admins a switch behind a confirm step.

export function PostingView({
  posting,
  isAdmin,
  onChange,
}: {
  posting: AdminPosting;
  isAdmin: boolean;
  onChange: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const { busy, fail, run } = useDo();
  const paused = posting.state === 'paused';
  const flip = () =>
    void run(async () => {
      await sendJson('PUT', '/api/admin/posting', { state: paused ? 'open' : 'paused' }, AdminPosting);
    }).then((ok) => {
      if (ok) {
        setConfirming(false);
        onChange();
      }
    });
  return (
    <div className="stack">
      <p>{paused ? m.admin_posting_paused() : m.admin_posting_open()}</p>
      {posting.changed_at === null ? null : (
        <p className="muted">
          {m.admin_posting_changed({
            date: when(posting.changed_at),
            who: posting.changed_by_handle ?? m.admin_system(),
          })}
        </p>
      )}
      {isAdmin ? (
        confirming ? (
          <>
            <p>{paused ? m.admin_posting_confirm_open() : m.admin_posting_confirm_pause()}</p>
            <ErrorLine fail={fail} />
            <p className="cluster">
              <button type="button" className="button" disabled={busy} onClick={flip}>
                {paused ? m.admin_posting_open_do() : m.admin_posting_pause_do()}
              </button>
              <button type="button" className="button" disabled={busy} onClick={() => setConfirming(false)}>
                {m.action_cancel()}
              </button>
            </p>
          </>
        ) : (
          <p>
            <button type="button" className="button" onClick={() => setConfirming(true)}>
              {paused ? m.admin_posting_open_do() : m.admin_posting_pause_do()}
            </button>
          </p>
        )
      ) : null}
    </div>
  );
}

export function PostingScreen({ me }: ScreenProps) {
  const load = useLoad('/api/admin/posting', AdminPosting);
  return (
    <>
      <h1>{m.admin_nav_posting()}</h1>
      <Loaded load={load}>
        {(posting, reload) => <PostingView posting={posting} isAdmin={me.role === 'admin'} onChange={reload} />}
      </Loaded>
    </>
  );
}
