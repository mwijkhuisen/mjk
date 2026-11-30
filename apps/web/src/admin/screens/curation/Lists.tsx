import { type AdminListVersion, AdminListVersions } from '@mjk/contracts';
import { type FormEvent, useState } from 'react';
import { Field } from '../../../components/auth/fields.tsx';
import { sendJson } from '../../../lib/api.ts';
import { formatDate } from '../../../lib/format.ts';
import { m } from '../../../paraglide/messages.js';
import type { ScreenProps } from '../index.ts';
import { ErrorLine, Loaded, useDo, useLoad } from '../lib.tsx';

// The Museumkaart list versions (K6; admins): the versions with N, and a new one (today, or a date not in the
// future and not older than the newest). The list is curated from museums' own sites (A§7.5), never from the association's own list.

export function ListsView({
  versions,
  onPublished,
}: {
  versions: readonly AdminListVersion[];
  onPublished: () => void;
}) {
  const [date, setDate] = useState('');
  const { busy, fail, run } = useDo();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // A version is never removed: ask first.
    if (!window.confirm(m.admin_cur_list_confirm())) return;
    void run(() => sendJson('POST', '/api/admin/list-versions', date === '' ? {} : { published_on: date })).then(
      (ok) => ok && onPublished(),
    );
  };
  return (
    <div className="stack">
      {versions.length === 0 ? (
        <p>{m.admin_cur_lists_empty()}</p>
      ) : (
        <ul className="stack">
          {versions.map((v) => (
            <li key={v.id}>
              {formatDate(v.published_on, 'nl')} · {m.admin_cur_list_n({ n: String(v.n) })}
              {v.published_by === null ? null : ` · ${v.published_by}`}
            </li>
          ))}
        </ul>
      )}
      <form method="post" className="stack" onSubmit={submit}>
        <Field
          type="date"
          label={m.admin_cur_list_date()}
          hint={m.admin_cur_list_date_hint()}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <ErrorLine fail={fail} />
        <p>
          <button type="submit" className="button" disabled={busy}>
            {m.admin_cur_list_publish()}
          </button>
        </p>
      </form>
    </div>
  );
}

export function ListsScreen(_: ScreenProps) {
  const load = useLoad('/api/admin/list-versions', AdminListVersions);
  return (
    <>
      <h1>{m.admin_cur_nav_lists()}</h1>
      <Loaded load={load}>{(d, reload) => <ListsView versions={d.items} onPublished={reload} />}</Loaded>
    </>
  );
}
