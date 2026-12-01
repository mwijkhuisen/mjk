import { AdminUserDetail, AdminUserList, AdminUserPatch, AdminUserQuery } from '@mjk/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { writeAudit } from '../../audit.ts';
import type { Db } from '../../db/kysely.ts';
import { setTrust } from '../../moderation/trust.ts';
import { type AdminMount, requireAdmin, requireStaff } from '../admin.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { parseParam, parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';
import { actionsWhere } from './actions.ts';

// Members for staff (P3c; A§14, owner Q2): GET /api/admin/users?q=, GET /api/admin/users/:id and
// PATCH /api/admin/users/:id. The lookup is exact (a handle or an address, both citext), never a search. The
// address is shown to admins only. A role change is for admins; trust is for staff (Q2); nobody changes their own
// role or trust (409). One audit_log row per change, of codes and the target's id: never the address.

type UserRow = {
  id: string;
  handle: string;
  display_name: string | null;
  email: string;
  role: 'user' | 'moderator' | 'admin';
  status: 'active' | 'banned' | 'deleted';
  banned_until: Date | null;
  ban_reason: string | null;
  trusted_at: Date | null;
  trust_hold_at: Date | null;
  profile_restricted_at: Date | null;
  created_at: Date;
  approved_photos: number;
  pending_photos: number;
  reviews: number;
};

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

/** The member's detail; `withEmail` only for an admin. Undefined when there is no such member. */
async function detailOf(db: Db, id: string, withEmail: boolean): Promise<AdminUserDetail | undefined> {
  const row = (
    await sql<UserRow>`
      SELECT u.id, u.handle::text AS handle, u.display_name, u.email::text AS email, u.role, u.status, u.banned_until,
             u.ban_reason, u.trusted_at, u.trust_hold_at, u.profile_restricted_at, u.created_at,
             (SELECT count(*) FROM media m WHERE m.user_id = u.id AND m.state = 'approved')::int AS approved_photos,
             (SELECT count(*) FROM media m WHERE m.user_id = u.id AND m.state = 'pending_review')::int AS pending_photos,
             (SELECT count(*) FROM review r WHERE r.user_id = u.id)::int AS reviews
        FROM app_user u WHERE u.id = ${id}::uuid`.execute(db)
  ).rows[0];
  if (row === undefined) return undefined;
  const actions = await actionsWhere(
    db,
    sql`a.id IN (SELECT id FROM moderation_action WHERE affected_user_id = ${id}::uuid
                  ORDER BY created_at DESC, id DESC LIMIT 20)`,
  );
  return {
    id: row.id,
    handle: row.handle,
    display_name: row.display_name,
    email: withEmail ? row.email : null,
    role: row.role,
    status: row.status,
    banned_until: iso(row.banned_until),
    ban_reason: row.ban_reason,
    trusted_at: iso(row.trusted_at),
    trust_hold_at: iso(row.trust_hold_at),
    profile_restricted_at: iso(row.profile_restricted_at),
    created_at: row.created_at.toISOString(),
    approved_photos: row.approved_photos,
    pending_photos: row.pending_photos,
    reviews: row.reviews,
    actions,
  };
}

export const mountUsers: AdminMount = (admin, { db }) => {
  admin.get('/users', async (c) => {
    requireStaff(c);
    const { q } = parseQuery(c, AdminUserQuery);
    // The schema holds q to a handle or an address, so a bound text compared with a citext column is all it takes.
    const rows = await db
      .selectFrom('app_user')
      .select(['id', 'handle', 'display_name', 'role', 'status'])
      .where(q.includes('@') ? 'email' : 'handle', '=', q)
      .limit(1)
      .execute();
    const items = rows.map((r) => ({
      id: r.id,
      handle: String(r.handle),
      display_name: r.display_name,
      role: r.role as 'user' | 'moderator' | 'admin',
      status: r.status as 'active' | 'banned' | 'deleted',
    }));
    return sendJson(c, AdminUserList, { items }, CACHE_PRIVATE);
  });

  admin.get('/users/:id', async (c) => {
    const staff = requireStaff(c);
    const id = parseParam('id', c.req.param('id'), z.uuid());
    const detail = await detailOf(db, id, staff.user.role === 'admin');
    if (detail === undefined) throw new ApiError('not_found');
    return sendJson(c, AdminUserDetail, detail, CACHE_PRIVATE);
  });

  admin.patch('/users/:id', async (c) => {
    const staff = requireStaff(c);
    const id = parseParam('id', c.req.param('id'), z.uuid());
    const patch = await readJson(c, AdminUserPatch);
    const actor = { actorId: staff.user.id, actorKind: staff.user.role } as const;
    if (patch.role !== undefined) {
      requireAdmin(c); // a moderator never changes a role (the PHASES criterion), whatever the target
      if (id === staff.user.id) throw new ApiError('conflict');
      const role = patch.role;
      await db.transaction().execute(async (trx) => {
        const done = await trx
          .updateTable('app_user')
          .set({ role })
          .where('id', '=', id)
          .where('status', '<>', 'deleted')
          .returning('id')
          .executeTakeFirst();
        if (done === undefined) throw new ApiError('not_found');
        await writeAudit(trx, { ...actor, action: 'user.role', targetKind: 'user', targetId: id, detail: { role } });
      });
    } else {
      if (id === staff.user.id) throw new ApiError('conflict');
      const trusted = patch.trusted === true;
      await db.transaction().execute(async (trx) => {
        // The ban's staff rule (moderation/actions.ts): a moderator never changes a staff account's trust.
        const target = await trx
          .selectFrom('app_user')
          .select('role')
          .where('id', '=', id)
          .where('status', '<>', 'deleted')
          .forUpdate()
          .executeTakeFirst();
        if (target === undefined) throw new ApiError('not_found');
        if (staff.user.role !== 'admin' && target.role !== 'user') throw new ApiError('forbidden');
        if (!(await setTrust(trx, id, trusted))) throw new ApiError('not_found');
        await writeAudit(trx, {
          ...actor,
          action: trusted ? 'user.trust' : 'user.untrust',
          targetKind: 'user',
          targetId: id,
        });
      });
    }
    const detail = await detailOf(db, id, staff.user.role === 'admin');
    if (detail === undefined) throw new ApiError('not_found');
    return sendJson(c, AdminUserDetail, detail, CACHE_PRIVATE);
  });
};
