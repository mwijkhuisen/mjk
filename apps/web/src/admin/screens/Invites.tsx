import { AdminInviteCreated, type AdminInviteItem, AdminInviteList } from '@mjk/contracts';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/auth/fields.tsx';
import { sendJson } from '../../lib/api.ts';
import { m } from '../../paraglide/messages.js';
import type { ScreenProps } from './index.ts';
import { ErrorLine, Paged, Select, useDo, usePaged, when } from './lib.tsx';

// Invites (E5; admins): create, the code shown once, the list and revoke (the invite expires now).

const STATE_LABEL = { open: m.admin_invite_open, used: m.admin_invite_used, expired: m.admin_invite_expired } as const;

/** The code, once: nothing here stores it, and a reload does not bring it back. */
export function CreatedCode({ created }: { created: AdminInviteCreated }) {
  return (
    <section className="stack" role="status">
      <h2>{m.admin_invite_code_h()}</h2>
      <p>
        <code>{created.code}</code>
      </p>
      <p>{m.admin_invite_code_once({ date: when(created.expires_at), n: String(created.max_uses) })}</p>
    </section>
  );
}

function InviteForm({ onCreated }: { onCreated: (c: AdminInviteCreated) => void }) {
  const [uses, setUses] = useState('1');
  const [days, setDays] = useState('14');
  const [email, setEmail] = useState('');
  const [locale, setLocale] = useState<'nl' | 'en'>('nl');
  const [note, setNote] = useState('');
  const { busy, fail, run } = useDo();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const body = {
        uses: Number(uses),
        days: Number(days),
        locale,
        ...(email.trim() === '' ? {} : { email: email.trim() }),
        ...(note.trim() === '' ? {} : { note: note.trim() }),
      };
      onCreated(await sendJson('POST', '/api/admin/invites', body, AdminInviteCreated));
      setEmail('');
      setNote('');
    });
  };
  const f = fail?.fields ?? {};
  return (
    <form method="post" className="stack" onSubmit={submit}>
      <Field
        type="number"
        label={m.admin_invite_uses()}
        min={1}
        max={1000}
        required
        value={uses}
        error={f.uses}
        onChange={(e) => setUses(e.target.value)}
      />
      <Field
        type="number"
        label={m.admin_invite_days()}
        min={1}
        max={365}
        required
        value={days}
        error={f.days}
        onChange={(e) => setDays(e.target.value)}
      />
      <Field
        type="email"
        label={m.admin_invite_email()}
        hint={m.admin_invite_email_hint()}
        value={email}
        error={f.email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <Select
        label={m.admin_invite_locale()}
        value={locale}
        onChange={(e) => setLocale(e.target.value === 'en' ? 'en' : 'nl')}
      >
        <option value="nl">{m.admin_locale_nl()}</option>
        <option value="en">{m.admin_locale_en()}</option>
      </Select>
      <Field
        type="text"
        label={m.admin_invite_note()}
        hint={m.admin_invite_note_hint()}
        maxLength={200}
        value={note}
        error={f.note}
        onChange={(e) => setNote(e.target.value)}
      />
      <ErrorLine fail={fail} />
      <p>
        <button type="submit" className="button" disabled={busy}>
          {m.admin_invite_create()}
        </button>
      </p>
    </form>
  );
}

export function InviteRow({ item, onRevoked }: { item: AdminInviteItem; onRevoked: () => void }) {
  const { busy, fail, run } = useDo();
  const revoke = () =>
    void run(() => sendJson('DELETE', `/api/admin/invites/${item.id}`)).then((ok) => ok && onRevoked());
  return (
    <li className="stack">
      <p>
        {STATE_LABEL[item.state]()} ·{' '}
        {m.admin_invite_uses_line({ used: String(item.uses), max: String(item.max_uses) })} ·{' '}
        {m.mod_until({ date: when(item.expires_at) })} · {item.created_by_handle ?? m.admin_system()}
      </p>
      {item.note === null ? null : <p dir="auto">{item.note}</p>}
      <ErrorLine fail={fail} />
      {item.state === 'open' ? (
        <p>
          <button type="button" className="button" disabled={busy} onClick={revoke}>
            {m.admin_invite_revoke()}
          </button>
        </p>
      ) : null}
    </li>
  );
}

export function InvitesScreen(_: ScreenProps) {
  const [created, setCreated] = useState<AdminInviteCreated | null>(null);
  const paged = usePaged('/api/admin/invites', AdminInviteList, (p) => p.next_cursor, 'cursor');
  return (
    <>
      <h1>{m.admin_nav_invites()}</h1>
      <InviteForm
        onCreated={(c) => {
          setCreated(c);
          paged.reset();
        }}
      />
      {created === null ? null : <CreatedCode created={created} />}
      <Paged paged={paged} empty={m.admin_invites_empty()}>
        <ul className="stack">
          {paged.items.map((item) => (
            <InviteRow key={item.id} item={item} onRevoked={paged.reset} />
          ))}
        </ul>
      </Paged>
    </>
  );
}
