import { AdminUserDetail, AdminUserList, type AdminUserSummary, ROLES } from '@mjk/contracts';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/auth/fields.tsx';
import { getJson, sendJson } from '../../lib/api.ts';
import { m } from '../../paraglide/messages.js';
import { AdminLink } from '../Layout.tsx';
import { ActionForm } from './ActionForm.tsx';
import type { ScreenProps } from './index.ts';
import { ErrorLine, Loaded, Select, useDo, useLoad, when } from './lib.tsx';
import { ActionsList } from './Notices.tsx';

// Members (E5): look one up by exact handle or email, then the detail with the role (admins), trust, ban and
// the profile restriction. Names, handles and reasons are text nodes.

const ROLE_LABEL = { user: m.admin_role_user, moderator: m.role_moderator, admin: m.role_admin } as const;
const STATUS_LABEL = {
  active: m.admin_status_active,
  banned: m.admin_status_banned,
  deleted: m.admin_status_deleted,
} as const;

export function MembersScreen(_: ScreenProps) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<AdminUserSummary[] | null>(null);
  const { busy, fail, run } = useDo();
  const search = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setFound(null);
      const r = await getJson(`/api/admin/users?q=${encodeURIComponent(q.trim())}`, AdminUserList);
      setFound(r.items);
    });
  };
  return (
    <>
      <h1>{m.admin_nav_members()}</h1>
      <form method="post" className="stack" onSubmit={search}>
        <Field
          type="text"
          label={m.admin_member_q()}
          hint={m.admin_member_q_hint()}
          value={q}
          maxLength={254}
          required
          onChange={(e) => setQ(e.target.value)}
        />
        <ErrorLine fail={fail} />
        <p>
          <button type="submit" className="button" disabled={busy}>
            {m.action_search()}
          </button>
        </p>
      </form>
      {found === null ? null : found.length === 0 ? (
        <p>{m.admin_member_none()}</p>
      ) : (
        <ul className="stack">
          {found.map((u) => (
            <li key={u.id}>
              <AdminLink to={{ page: 'member', id: u.id }}>{u.display_name ?? u.handle}</AdminLink>
              {` (${u.handle}) · ${ROLE_LABEL[u.role]()} · ${STATUS_LABEL[u.status]()}`}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function RoleControl({ user, onDone }: { user: AdminUserDetail; onDone: () => void }) {
  const [role, setRole] = useState<AdminUserDetail['role']>(user.role);
  const { busy, fail, run } = useDo();
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await sendJson('PATCH', `/api/admin/users/${user.id}`, { role }, AdminUserDetail);
    }).then((ok) => ok && onDone());
  };
  return (
    <form method="post" className="stack" onSubmit={save}>
      <Select
        label={m.admin_role()}
        value={role}
        onChange={(e) => setRole(ROLES.find((r) => r === e.target.value) ?? user.role)}
      >
        {ROLES.map((r) => (
          <option key={r} value={r}>
            {ROLE_LABEL[r]()}
          </option>
        ))}
      </Select>
      <ErrorLine fail={fail} />
      <p>
        <button type="submit" className="button" disabled={busy || role === user.role}>
          {m.action_save()}
        </button>
      </p>
    </form>
  );
}

function TrustControl({ user, onDone }: { user: AdminUserDetail; onDone: () => void }) {
  const { busy, fail, run } = useDo();
  const trusted = user.trusted_at !== null;
  const toggle = () =>
    void run(async () => {
      await sendJson('PATCH', `/api/admin/users/${user.id}`, { trusted: !trusted }, AdminUserDetail);
    }).then((ok) => ok && onDone());
  return (
    <>
      <ErrorLine fail={fail} />
      <p>
        <button type="button" className="button" disabled={busy} onClick={toggle}>
          {trusted ? m.admin_trust_off() : m.admin_trust_on()}
        </button>
      </p>
    </>
  );
}

/** `own`: the signed-in staff member's own account, where the api refuses every change (409). */
export function MemberView({
  user,
  isAdmin,
  own,
  onChange,
}: {
  user: AdminUserDetail;
  isAdmin: boolean;
  own: boolean;
  onChange: () => void;
}) {
  const submit = (body: object) => sendJson('POST', '/api/admin/actions', body);
  return (
    <div className="stack">
      <dl className="stack">
        <div>
          <dt>{m.admin_member_name()}</dt>
          <dd>
            {user.display_name ?? user.handle} ({user.handle})
          </dd>
        </div>
        {user.email === null ? null : (
          <div>
            <dt>{m.admin_member_email()}</dt>
            <dd>{user.email}</dd>
          </div>
        )}
        <div>
          <dt>{m.admin_role()}</dt>
          <dd>{ROLE_LABEL[user.role]()}</dd>
        </div>
        <div>
          <dt>{m.admin_member_status()}</dt>
          <dd>
            {STATUS_LABEL[user.status]()}
            {user.banned_until === null ? '' : ` · ${m.mod_until({ date: when(user.banned_until) })}`}
          </dd>
        </div>
        {user.ban_reason === null ? null : (
          <div>
            <dt>{m.admin_member_ban_reason()}</dt>
            <dd dir="auto">{user.ban_reason}</dd>
          </div>
        )}
        <div>
          <dt>{m.admin_member_trust()}</dt>
          <dd>
            {user.trusted_at === null
              ? m.admin_member_not_trusted()
              : m.admin_member_trusted({ date: when(user.trusted_at) })}
            {user.trust_hold_at === null ? '' : ` · ${m.admin_member_hold({ date: when(user.trust_hold_at) })}`}
          </dd>
        </div>
        <div>
          <dt>{m.admin_member_profile()}</dt>
          <dd>
            {user.profile_restricted_at === null
              ? m.admin_member_profile_open()
              : m.admin_member_profile_restricted({ date: when(user.profile_restricted_at) })}
          </dd>
        </div>
        <div>
          <dt>{m.admin_member_counts()}</dt>
          <dd>
            {m.admin_member_counts_line({
              reviews: String(user.reviews),
              approved: String(user.approved_photos),
              pending: String(user.pending_photos),
            })}
          </dd>
        </div>
        <div>
          <dt>{m.admin_member_since()}</dt>
          <dd>{when(user.created_at)}</dd>
        </div>
      </dl>
      {own ? (
        <p className="muted">{m.admin_member_own()}</p>
      ) : (
        <>
          {isAdmin ? (
            <section className="stack">
              <h2>{m.admin_role()}</h2>
              <RoleControl user={user} onDone={onChange} />
            </section>
          ) : null}
          {user.status === 'deleted' ? null : (
            <>
              <section className="stack">
                <h2>{m.admin_member_trust()}</h2>
                <TrustControl user={user} onDone={onChange} />
              </section>
              <section className="stack">
                <h2>{m.admin_member_access()}</h2>
                <ActionForm
                  options={[
                    user.status === 'banned'
                      ? { target_kind: 'user', target_id: user.id, type: 'unban' }
                      : { target_kind: 'user', target_id: user.id, type: 'ban' },
                  ]}
                  submit={submit}
                  onDone={onChange}
                />
              </section>
              <section className="stack">
                <h2>{m.admin_member_profile()}</h2>
                <ActionForm
                  options={[
                    user.profile_restricted_at === null
                      ? { target_kind: 'profile', target_id: user.id, type: 'restrict' }
                      : { target_kind: 'profile', target_id: user.id, type: 'restore' },
                  ]}
                  submit={submit}
                  onDone={onChange}
                />
              </section>
            </>
          )}
        </>
      )}
      <section className="stack">
        <h2>{m.admin_actions_h()}</h2>
        <ActionsList actions={user.actions} />
      </section>
    </div>
  );
}

export function MemberScreen({ route, me }: ScreenProps) {
  const id = route.page === 'member' ? route.id : '';
  const load = useLoad(`/api/admin/users/${id}`, AdminUserDetail);
  return (
    <>
      <h1>{m.admin_h_member()}</h1>
      <p>
        <AdminLink to={{ page: 'members' }}>{m.admin_nav_members()}</AdminLink>
      </p>
      <Loaded load={load}>
        {(user, reload) => (
          <MemberView user={user} isAdmin={me.role === 'admin'} own={user.handle === me.handle} onChange={reload} />
        )}
      </Loaded>
    </>
  );
}
