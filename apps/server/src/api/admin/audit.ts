import { AdminAuditList, AdminAuditQuery } from '@mjk/contracts';
import { sql } from 'kysely';
import { type AdminMount, requireAdmin } from '../admin.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';

// The audit log for admins (P3c; A§8, A§14): GET /api/admin/audit?before=&limit=, newest first by id (the one
// indexed column), `before` exclusive. Ids are bigints and travel as decimal strings (the contract holds `before`
// to the bigint range, so its cast cannot fail). A read writes no row.

type Row = {
  id: string;
  at: Date;
  actor_handle: string | null;
  actor_kind: 'user' | 'moderator' | 'admin' | 'system';
  action: string;
  target_kind: string | null;
  target_id: string | null;
  detail: Record<string, string | number | boolean | null>;
};

export const mountAudit: AdminMount = (admin, { db }) => {
  admin.get('/audit', async (c) => {
    requireAdmin(c);
    const q = parseQuery(c, AdminAuditQuery);
    const rows = (
      await sql<Row>`
        SELECT a.id::text AS id, a.at, u.handle::text AS actor_handle, a.actor_kind, a.action, a.target_kind,
               a.target_id, a.detail
          FROM audit_log a LEFT JOIN app_user u ON u.id = a.actor_id
         WHERE ${q.before === undefined ? sql`TRUE` : sql`a.id < ${q.before}::bigint`}
         ORDER BY a.id DESC
         LIMIT ${q.limit + 1}`.execute(db)
    ).rows;
    const page = rows.slice(0, q.limit);
    const items = page.map((r) => ({ ...r, at: r.at.toISOString() }));
    const last = page[page.length - 1];
    return sendJson(
      c,
      AdminAuditList,
      { items, next_before: rows.length > q.limit && last !== undefined ? last.id : null },
      CACHE_PRIVATE,
    );
  });
};
