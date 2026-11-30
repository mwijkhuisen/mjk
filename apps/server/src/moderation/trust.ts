import { sql } from 'kysely';
import type { Db } from '../db/kysely.ts';

// P3c PR 2 (A§13.1; owner Q2, Q3): who is trusted. The database's clock only.

/**
 * Sets (`trusted`) or clears a member's trust and the hold that goes with it: a moderator who sets trust by hand
 * lifts the hold, one who revokes it sets the hold, so the automatic rule never promotes the member again (Q3).
 * Returns whether the member exists and is not deleted. It writes no audit row: the caller does, in the same
 * transaction (`user.trust` or `user.untrust`).
 */
export async function setTrust(trx: Db, userId: string, trusted: boolean): Promise<boolean> {
  const row = await trx
    .updateTable('app_user')
    .set(
      trusted
        ? { trusted_at: sql<Date>`now()`, trust_hold_at: null }
        : { trusted_at: null, trust_hold_at: sql<Date>`now()` },
    )
    .where('id', '=', userId)
    .where('status', '<>', 'deleted')
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * The trust rule (public.promote_trusted_members, audited by the function): promotes `userId`, or every member
 * who qualifies when it is null. Returns the number promoted. Run as mjk_worker; the api may not execute it.
 */
export async function promoteTrusted(db: Db, userId: string | null): Promise<number> {
  const r = await sql<{ n: number }>`SELECT public.promote_trusted_members(${userId}::uuid) AS n`.execute(db);
  return Number(r.rows[0]?.n ?? 0);
}
