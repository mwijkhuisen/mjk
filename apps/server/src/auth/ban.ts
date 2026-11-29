import type { Db } from '../db/kysely.ts';

/**
 * Bans a member (A§9) in the caller's transaction: the status, the end and the reason, and every session of the
 * member go together, so the ban takes effect when that transaction commits and a rollback undoes all of it. It
 * writes no audit row: the moderation route that calls it writes one per request (P3c). The reason lives only in
 * `app_user.ban_reason`. Returns whether the user existed.
 */
export async function banUser(trx: Db, a: { userId: string; until: Date | null; reason: string }): Promise<boolean> {
  const user = await trx
    .updateTable('app_user')
    .set({ status: 'banned', banned_until: a.until, ban_reason: a.reason })
    .where('id', '=', a.userId)
    .returning('id')
    .executeTakeFirst();
  if (user === undefined) return false;
  await trx.deleteFrom('session').where('user_id', '=', a.userId).execute();
  return true;
}
