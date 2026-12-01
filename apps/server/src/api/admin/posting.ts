import { AdminPosting, AdminPostingPut } from '@mjk/contracts';
import { sql } from 'kysely';
import { writeAudit } from '../../audit.ts';
import type { Db } from '../../db/kysely.ts';
import { type AdminMount, requireAdmin, requireStaff } from '../admin.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { sendJson } from '../respond.ts';

// The posting pause (P3c; owner Q11): GET /api/admin/posting (staff) and PUT /api/admin/posting (admins). One row;
// a change stamps who and when and writes one audit row (`posting.pause` or `posting.open`); the same state again
// is a 200 with no row. The public routes read the row on each request (posting.ts).

async function current(db: Db) {
  const row = await sql<{ state: 'open' | 'paused'; changed_at: Date | null; changed_by_handle: string | null }>`
    SELECT p.state, p.changed_at, u.handle::text AS changed_by_handle
      FROM posting p LEFT JOIN app_user u ON u.id = p.changed_by`.execute(db);
  const r = row.rows[0];
  if (r === undefined) throw new Error('posting_row_missing');
  return { state: r.state, changed_at: r.changed_at?.toISOString() ?? null, changed_by_handle: r.changed_by_handle };
}

export const mountPosting: AdminMount = (admin, { db }) => {
  admin.get('/posting', async (c) => {
    requireStaff(c);
    return sendJson(c, AdminPosting, await current(db), CACHE_PRIVATE);
  });

  admin.put('/posting', async (c) => {
    const staff = requireAdmin(c);
    const { state } = await readJson(c, AdminPostingPut);
    await db.transaction().execute(async (trx) => {
      // Only a change stamps and audits; a second request for the same state matches no row.
      const changed = await trx
        .updateTable('posting')
        .set({ state, changed_at: sql<Date>`now()`, changed_by: staff.user.id })
        .where('state', '<>', state)
        .returning('state')
        .executeTakeFirst();
      if (changed === undefined) return;
      await writeAudit(trx, {
        actorId: staff.user.id,
        actorKind: staff.user.role,
        action: state === 'paused' ? 'posting.pause' : 'posting.open',
        targetKind: null,
        targetId: null,
      });
    });
    return sendJson(c, AdminPosting, await current(db), CACHE_PRIVATE);
  });
};
