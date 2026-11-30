import { type AdminChangeItem, AdminChangeList, CHANGE_ORIGINS, PRESENCE_CHOICES } from '@mjk/contracts';
import { useState } from 'react';
import { Field } from '../../../components/auth/fields.tsx';
import { sendJson } from '../../../lib/api.ts';
import { m } from '../../../paraglide/messages.js';
import { AdminLink } from '../../Layout.tsx';
import type { ScreenProps } from '../index.ts';
import { ageText, ErrorLine, type Fail, Paged, Select, useDo, usePaged } from '../lib.tsx';
import { fieldLabel, ORIGIN, SOURCE, valueText } from './labels.ts';

// The change queue (K6): sync changes and members' reports, the old and the new value side by side. The reporter's
// handle, the note and every value are text nodes. Apply (a presence change takes its choice) or reject.

const CHOICE = {
  keep: m.admin_cur_choice_keep,
  hide: m.admin_cur_choice_hide,
  close: m.admin_cur_choice_close,
} as const;

export type ApplyBody = { choice?: (typeof PRESENCE_CHOICES)[number]; date?: string };

/** The old and the new value of one change (also used by a sync run's detail). */
export function ChangeValues({ item }: { item: AdminChangeItem }) {
  return (
    <dl className="cluster">
      <dt>{m.admin_cur_old()}</dt>
      <dd>{valueText(item.field, item.old)}</dd>
      <dt>{m.admin_cur_new()}</dt>
      <dd>{valueText(item.field, item.new)}</dd>
    </dl>
  );
}

export function ChangeCard({
  item,
  done,
  busy,
  fail,
  onApply,
  onReject,
}: {
  item: AdminChangeItem;
  done: 'applied' | 'rejected' | null;
  busy: boolean;
  fail: Fail | null;
  onApply: (body: ApplyBody) => void;
  onReject: () => void;
}) {
  const presence = item.field === 'presence';
  const [choice, setChoice] = useState<(typeof PRESENCE_CHOICES)[number]>('keep');
  const [date, setDate] = useState('');
  const apply = () => onApply(presence ? (choice === 'close' ? { choice, date } : { choice }) : {});
  return (
    <article className="stack">
      <p>
        <AdminLink to={{ page: 'museum', id: item.museum_id }}>{item.museum_name}</AdminLink> · {fieldLabel(item.field)}
      </p>
      <ChangeValues item={item} />
      <p className="muted">
        {ORIGIN[item.origin]()}
        {item.source === null ? null : ` · ${SOURCE[item.source]()}`}
        {item.reporter_handle === null ? null : ` · ${m.admin_cur_reporter()}: `}
        {item.reporter_handle}
        {` · ${ageText(item.age_s)}`}
      </p>
      {item.note === null ? null : (
        <p dir="auto">
          {m.admin_cur_note()}: {item.note}
        </p>
      )}
      {done === null ? (
        <>
          {presence ? (
            <>
              <Select
                label={m.admin_cur_choice()}
                value={choice}
                onChange={(e) => setChoice(PRESENCE_CHOICES.find((c) => c === e.target.value) ?? 'keep')}
              >
                {PRESENCE_CHOICES.map((c) => (
                  <option key={c} value={c}>
                    {CHOICE[c]()}
                  </option>
                ))}
              </Select>
              {choice === 'close' ? (
                <Field
                  type="date"
                  label={m.admin_cur_close_date()}
                  required
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              ) : null}
            </>
          ) : null}
          <ErrorLine fail={fail} />
          <p className="cluster">
            <button
              type="button"
              className="button"
              disabled={busy || (presence && choice === 'close' && date === '')}
              onClick={apply}
            >
              {m.admin_approve()}
            </button>
            <button type="button" className="button" disabled={busy} onClick={onReject}>
              {m.admin_reject()}
            </button>
          </p>
        </>
      ) : (
        <p role="status">{done === 'applied' ? m.admin_cur_applied() : m.admin_cur_rejected()}</p>
      )}
    </article>
  );
}

function Item({ item }: { item: AdminChangeItem }) {
  const [done, setDone] = useState<'applied' | 'rejected' | null>(null);
  const { busy, fail, run } = useDo();
  const send = (verb: 'apply' | 'reject', body: ApplyBody, to: 'applied' | 'rejected') =>
    void run(() => sendJson('POST', `/api/admin/museum-changes/${item.id}/${verb}`, body)).then(
      (ok) => ok && setDone(to),
    );
  return (
    <ChangeCard
      item={item}
      done={done}
      busy={busy}
      fail={fail}
      onApply={(b) => send('apply', b, 'applied')}
      onReject={() => send('reject', {}, 'rejected')}
    />
  );
}

export function ChangesScreen(_: ScreenProps) {
  const [origin, setOrigin] = useState('');
  const path = origin === '' ? '/api/admin/museum-changes' : `/api/admin/museum-changes?origin=${origin}`;
  const paged = usePaged(path, AdminChangeList, (p) => p.next_cursor, 'cursor');
  return (
    <>
      <h1>{m.admin_cur_nav_changes()}</h1>
      <Select
        label={m.admin_cur_origin()}
        value={origin}
        onChange={(e) => setOrigin(CHANGE_ORIGINS.find((o) => o === e.target.value) ?? '')}
      >
        <option value="">{m.admin_cur_origin_all()}</option>
        {CHANGE_ORIGINS.map((o) => (
          <option key={o} value={o}>
            {ORIGIN[o]()}
          </option>
        ))}
      </Select>
      <Paged paged={paged} empty={m.admin_cur_changes_empty()}>
        <div className="stack">
          {paged.items.map((item) => (
            <Item key={item.id} item={item} />
          ))}
        </div>
      </Paged>
    </>
  );
}
