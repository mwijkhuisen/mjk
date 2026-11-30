import { ActionResult, AdminPhotoQueue, type AdminPhotoQueueItem } from '@mjk/contracts';
import { useState } from 'react';
import { sendJson } from '../../lib/api.ts';
import { m } from '../../paraglide/messages.js';
import { previewUrl } from '../media.ts';
import { type ActionBody, ActionForm } from './ActionForm.tsx';
import type { ScreenProps } from './index.ts';
import { ageText, ErrorLine, type Fail, Paged, useDo, usePaged } from './lib.tsx';

// The photo queue (E5): the pending photo through the staff preview only, then approve or reject with a ground.

type Done = { kind: 'approved' | 'rejected'; sameFile: number };

export function PhotoCard({
  item,
  done,
  onApprove,
  onReject,
  busy,
  fail,
}: {
  item: AdminPhotoQueueItem;
  done: Done | null;
  onApprove: () => void;
  onReject: (body: ActionBody) => Promise<void>;
  busy: boolean;
  fail: Fail | null;
}) {
  const [rejecting, setRejecting] = useState(false);
  return (
    <article className="stack">
      <img
        src={previewUrl(item.id, 1200)}
        width={item.width}
        height={item.height}
        alt={item.alt_text ?? m.admin_photo_no_alt()}
        loading="lazy"
      />
      <p>
        {item.museum_name} · {item.author_handle ?? m.admin_former_member()} · {ageText(item.age_s)}
      </p>
      <p className="muted">{m.admin_photo_author_approved({ n: String(item.author_approved) })}</p>
      {done === null ? (
        <>
          <ErrorLine fail={fail} />
          <p className="cluster">
            <button type="button" className="button" disabled={busy} onClick={onApprove}>
              {m.admin_approve()}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => setRejecting(!rejecting)}>
              {m.admin_reject()}
            </button>
          </p>
          {rejecting ? (
            <ActionForm
              options={[{ target_kind: 'media', target_id: item.id, type: 'reject' }]}
              submit={onReject}
              onDone={() => setRejecting(false)}
            />
          ) : null}
        </>
      ) : (
        <p role="status">
          {done.kind === 'approved' ? m.admin_photo_approved() : m.admin_photo_rejected()}
          {done.sameFile > 0 ? ` ${m.admin_same_file({ n: String(done.sameFile) })}` : ''}
        </p>
      )}
    </article>
  );
}

function Item({ item }: { item: AdminPhotoQueueItem }) {
  const [done, setDone] = useState<Done | null>(null);
  const { busy, fail, run } = useDo();
  const approve = () =>
    void run(async () => {
      const r = await sendJson('POST', `/api/admin/media/${item.id}/approve`, undefined, ActionResult);
      setDone({ kind: 'approved', sameFile: r.same_file.length });
    });
  const reject = async (body: ActionBody) => {
    const r = await sendJson('POST', '/api/admin/actions', body, ActionResult);
    setDone({ kind: 'rejected', sameFile: r.same_file.length });
  };
  return <PhotoCard item={item} done={done} onApprove={approve} onReject={reject} busy={busy} fail={fail} />;
}

export function PhotosScreen(_: ScreenProps) {
  const paged = usePaged('/api/admin/queue/photos', AdminPhotoQueue, (p) => p.next_cursor, 'cursor');
  return (
    <>
      <h1>{m.admin_nav_photos()}</h1>
      <Paged paged={paged} empty={m.admin_photos_empty()}>
        <div className="stack">
          {paged.items.map((item) => (
            <Item key={item.id} item={item} />
          ))}
        </div>
      </Paged>
    </>
  );
}
