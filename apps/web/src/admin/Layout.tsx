import type { AdminMe } from '@mjk/contracts';
import type { MouseEvent, ReactNode } from 'react';
import { m } from '../paraglide/messages.js';
import { type AdminRoute, adminNavigate, adminOnly, adminPathOf } from './router.ts';

// The admin shell (P3c E5): the navigation (links by role), the signed-in line with sign-out and a main
// region. Each screen renders its own heading (`screenTitle`).

/** The heading of a screen; one `m.*` call per page, never a computed key. */
export function screenTitle(route: AdminRoute): string {
  switch (route.page) {
    case 'queue':
      return m.admin_nav_queue();
    case 'photos':
      return m.admin_nav_photos();
    case 'notices':
      return m.admin_nav_notices();
    case 'notice':
      return m.admin_h_notice();
    case 'appeals':
      return m.admin_nav_appeals();
    case 'members':
      return m.admin_nav_members();
    case 'member':
      return m.admin_h_member();
    case 'invites':
      return m.admin_nav_invites();
    case 'audit':
      return m.admin_nav_audit();
    case 'posting':
      return m.admin_nav_posting();
    case 'museums':
      return m.admin_cur_nav_museums();
    case 'museum':
      return m.admin_cur_h_museum();
    case 'changes':
      return m.admin_cur_nav_changes();
    case 'syncs':
      return m.admin_cur_nav_syncs();
    case 'sync':
      return m.admin_cur_h_sync();
    case 'matches':
      return m.admin_cur_nav_matches();
    case 'lists':
      return m.admin_cur_nav_lists();
    case 'status':
      return m.admin_status_nav();
    case 'not_found':
      return m.admin_not_found_title();
  }
}

const NAV: readonly AdminRoute[] = [
  { page: 'queue' },
  { page: 'photos' },
  { page: 'notices' },
  { page: 'changes' },
  { page: 'appeals' },
  { page: 'members' },
  { page: 'invites' },
  { page: 'audit' },
  { page: 'posting' },
  { page: 'museums' },
  { page: 'syncs' },
  { page: 'matches' },
  { page: 'lists' },
  { page: 'status' },
];

/** An <a href> that navigates in place on a plain left click. */
export function AdminLink({ to, current, children }: { to: AdminRoute; current?: boolean; children: ReactNode }) {
  const href = adminPathOf(to);
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    adminNavigate(href);
  };
  return (
    <a href={href} onClick={go} aria-current={current === true ? 'page' : undefined}>
      {children}
    </a>
  );
}

const DETAIL_OF: Partial<Record<AdminRoute['page'], AdminRoute['page']>> = {
  notice: 'notices',
  member: 'members',
  museum: 'museums',
  sync: 'syncs',
};

const roleText = (role: AdminMe['role']) => (role === 'admin' ? m.role_admin() : m.role_moderator());

type Props = {
  me: AdminMe;
  route: AdminRoute;
  signOut: { busy: boolean; onClick: () => void };
  /** An error line (the sign-out's failure), shown under the account line. */
  error?: ReactNode;
  children: ReactNode;
};

export function Layout({ me, route, signOut, error, children }: Props) {
  // A detail belongs to its list in the navigation.
  const section = DETAIL_OF[route.page] ?? route.page;
  return (
    <>
      <header className="site-header">
        <nav aria-label={m.admin_nav_label()}>
          <ul className="site-nav">
            {NAV.filter((r) => me.role === 'admin' || !adminOnly(r.page)).map((r) => (
              <li key={r.page}>
                <AdminLink to={r} current={section === r.page}>
                  {screenTitle(r)}
                </AdminLink>
              </li>
            ))}
          </ul>
        </nav>
        <p className="cluster">
          <span>{m.admin_signed_in({ handle: me.handle, role: roleText(me.role) })}</span>
          <button type="button" className="button" disabled={signOut.busy} onClick={signOut.onClick}>
            {m.action_signout()}
          </button>
        </p>
        {error}
      </header>
      <main id="main" className="page stack" tabIndex={-1}>
        {children}
      </main>
    </>
  );
}
