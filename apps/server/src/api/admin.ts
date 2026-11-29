import { AdminMe } from '@mjk/contracts';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import type { Session, SessionUser } from '../auth/session.ts';
import type { ApiDeps } from './app.ts';
import { CACHE_PRIVATE } from './cache.ts';
import { ApiError, respondError } from './errors.ts';
import { isAdminHost } from './middleware/access-jwt.ts';
import type { SiteDeps } from './middleware/csrf.ts';
import type { ApiEnv } from './middleware/request.ts';
import { sendJson } from './respond.ts';

// The admin host's gate (D22, ADR-0004, A§9, A§14). By the time a request gets here:
//   - accessJwt has refused every admin-host request without a valid Access JWT (401), the auth
//     routes included, and buildApp has answered `/api/admin/*` with 404 on any other host;
//   - the session middleware has kept a session only when it belongs to this host and its user's
//     email equals the JWT's (else `adminMismatch`).
// `/api/admin/*` then needs that session (401 without one; 403 for another email than the JWT's)
// and the role `moderator` or `admin` (else 403). Every admin answer is private, no-store.

/** Registers routes on the `/api/admin` sub-app, behind the gate below (P3c). */
export type AdminMount = (admin: Hono<ApiEnv>, deps: ApiDeps) => void;

/** A staff member's session on the admin host: the gate has checked the host and the role. */
export type StaffSession = Session & { user: SessionUser & { role: 'moderator' | 'admin' } };

/** The signed-in moderator or admin (the gate guarantees one; a route that runs without it is a 403). */
export function requireStaff(c: Context<ApiEnv>): StaffSession {
  const s = c.get('session');
  if (s === undefined || s.host !== 'admin' || (s.user.role !== 'moderator' && s.user.role !== 'admin'))
    throw new ApiError('forbidden');
  return s as StaffSession;
}

/** Admin-only routes (A§14: appeals, roles, curation writes): a moderator gets 403. */
export function requireAdmin(c: Context<ApiEnv>): StaffSession {
  const s = requireStaff(c);
  if (s.user.role !== 'admin') throw new ApiError('forbidden');
  return s;
}

export function adminRoutes(deps: ApiDeps, mounts: readonly AdminMount[] = []): Hono<ApiEnv> {
  const admin = new Hono<ApiEnv>();
  admin.use('*', async (c, next) => {
    const session = c.get('session');
    if (session === undefined) return respondError(c, c.get('adminMismatch') === true ? 'forbidden' : 'unauthorized');
    if (session.host !== 'admin') return respondError(c, 'unauthorized');
    if (session.user.role !== 'moderator' && session.user.role !== 'admin') return respondError(c, 'forbidden');
    await next();
  });
  // The smallest admin route (A§14): who is signed in on the admin host. The admin SPA's sign-in uses it.
  admin.get('/me', (c) => {
    const user = c.get('session')?.user;
    if (user === undefined || user.role === 'user') return respondError(c, 'forbidden');
    return sendJson(c, AdminMe, { handle: user.handle, role: user.role }, CACHE_PRIVATE);
  });
  for (const mount of mounts) mount(admin, deps);
  return admin;
}

/**
 * Routes that do not exist on the admin host (A§14: sign-up and uploads, a 404 there; Caddy refuses
 * them first). Explicit here so that P3b's upload routes are born refused on the admin host.
 */
export function publicOnly(site: SiteDeps): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    if (isAdminHost(c.req.header('host'), site.adminHost)) return respondError(c, 'not_found');
    await next();
  };
}
