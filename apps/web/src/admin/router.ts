import { useSyncExternalStore } from 'react';

// The admin SPA's own small router (P3c E5): Dutch paths, no server render, `admin.html` for every path
// (Caddy). Pure functions plus history.pushState; no regex on request text but one fixed-length id check.

export type AdminRoute =
  | { page: 'queue' }
  | { page: 'photos' }
  | { page: 'notices' }
  | { page: 'notice'; id: string }
  | { page: 'appeals' }
  | { page: 'members' }
  | { page: 'member'; id: string }
  | { page: 'invites' }
  | { page: 'audit' }
  | { page: 'posting' }
  | { page: 'museums' }
  | { page: 'museum'; id: string }
  | { page: 'changes' }
  | { page: 'syncs' }
  | { page: 'sync'; id: string }
  | { page: 'matches' }
  | { page: 'lists' }
  | { page: 'status' }
  | { page: 'not_found' };

export type AdminPage = AdminRoute['page'];

const SIMPLE = {
  fotos: 'photos',
  meldingen: 'notices',
  bezwaren: 'appeals',
  leden: 'members',
  uitnodigingen: 'invites',
  logboek: 'audit',
  plaatsen: 'posting',
  musea: 'museums',
  wijzigingen: 'changes',
  synchronisaties: 'syncs',
  koppelen: 'matches',
  lijsten: 'lists',
  status: 'status',
} as const;
const SIMPLE_PATH = {
  photos: '/fotos',
  notices: '/meldingen',
  appeals: '/bezwaren',
  members: '/leden',
  invites: '/uitnodigingen',
  audit: '/logboek',
  posting: '/plaatsen',
  museums: '/musea',
  changes: '/wijzigingen',
  syncs: '/synchronisaties',
  matches: '/koppelen',
  lists: '/lijsten',
  status: '/status',
} as const;

/** Only admins see these (the api answers 403 to a moderator on them too). */
const ADMIN_ONLY: readonly AdminPage[] = [
  'appeals',
  'invites',
  'audit',
  'museums',
  'museum',
  'syncs',
  'sync',
  'matches',
  'lists',
];
export const adminOnly = (page: AdminPage): boolean => ADMIN_ONLY.includes(page);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isId = (s: string | undefined): s is string => s !== undefined && s.length === 36 && UUID.test(s);

/** A sync run's id: a positive integer of at most 18 digits (`museum_sync_run.id` is a bigint). */
const isRunId = (s: string): boolean => {
  if (s.length === 0 || s.length > 18 || s.charCodeAt(0) === 48) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
};

const NOT_FOUND: AdminRoute = { page: 'not_found' };

/** The route of a pathname (no query, no hash: those make it not found). Split once, no backtracking. */
export function adminRouteOf(path: string): AdminRoute {
  if (path === '/') return { page: 'queue' };
  if (path.length > 200 || path.charCodeAt(0) !== 47) return NOT_FOUND;
  const [, head, id, ...rest] = path.split('/');
  if (head === undefined || rest.length > 0) return NOT_FOUND;
  if (id === undefined) return Object.hasOwn(SIMPLE, head) ? { page: SIMPLE[head as keyof typeof SIMPLE] } : NOT_FOUND;
  if (head === 'synchronisaties') return isRunId(id) ? { page: 'sync', id } : NOT_FOUND;
  if (!isId(id)) return NOT_FOUND;
  if (head === 'musea') return { page: 'museum', id };
  if (head === 'meldingen') return { page: 'notice', id };
  if (head === 'leden') return { page: 'member', id };
  return NOT_FOUND;
}

export function adminPathOf(route: AdminRoute): string {
  switch (route.page) {
    case 'queue':
      return '/';
    case 'notice':
      return `/meldingen/${route.id}`;
    case 'member':
      return `/leden/${route.id}`;
    case 'museum':
      return `/musea/${route.id}`;
    case 'sync':
      return `/synchronisaties/${route.id}`;
    case 'not_found':
      return '/';
    default:
      return SIMPLE_PATH[route.page];
  }
}

const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  addEventListener('popstate', fn);
  return () => {
    listeners.delete(fn);
    removeEventListener('popstate', fn);
  };
};
const pathname = () => location.pathname;

export function adminNavigate(to: string): void {
  if (to === location.pathname) return;
  history.pushState(null, '', to);
  for (const fn of listeners) fn();
}

/** The current route; `navigate` changes it in place. */
export function useAdminRoute(): { route: AdminRoute; navigate: (to: AdminRoute) => void } {
  const path = useSyncExternalStore(subscribe, pathname, () => '/');
  return { route: adminRouteOf(path), navigate: (to) => adminNavigate(adminPathOf(to)) };
}
