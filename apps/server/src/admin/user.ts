import { Handle, ROLES } from '@mjk/contracts';
import { setTrust } from '../moderation/trust.ts';
import { AdminError, EXIT_NOT_FOUND, EXIT_USAGE } from '../museums/curation.ts';
import type { Command } from './cli.ts';

/** `admin user role <handle> <role>`: the only way a member becomes a moderator or admin. */
export const userRole: Command['run'] = async (ctx) => {
  const [rawHandle, role] = ctx.pos as [string, string];
  const handle = Handle.safeParse(rawHandle);
  if (!handle.success || !(ROLES as readonly string[]).includes(role)) throw new AdminError(EXIT_USAGE, 'usage');
  await ctx.db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable('app_user')
      .set({ role })
      .where('handle', '=', handle.data)
      .returning('id')
      .executeTakeFirst();
    if (row === undefined) throw new AdminError(EXIT_NOT_FOUND, 'user_not_found');
    await trx
      .insertInto('audit_log')
      .values({
        actor_kind: 'admin',
        actor_id: null,
        action: 'user.role',
        target_kind: 'user',
        target_id: row.id,
        detail: JSON.stringify({ role }),
      })
      .execute();
  });
  ctx.io.out(`user ${handle.data} role ${role}`);
  return 0;
};

/**
 * `admin user trust <handle> [--revoke]`: a trusted member's photos are published once attached (A§12); revoking
 * stops every publish not yet approved and holds the automatic rule (Q3), setting it lifts the hold. Photos
 * already pending stay pending (owner, N2): P3c's queue decides them.
 */
export const userTrust: Command['run'] = async (ctx) => {
  const handle = Handle.safeParse(ctx.pos[0]);
  if (!handle.success) throw new AdminError(EXIT_USAGE, 'usage');
  const revoke = ctx.flags.has('revoke');
  await ctx.db.transaction().execute(async (trx) => {
    const row = await trx.selectFrom('app_user').select('id').where('handle', '=', handle.data).executeTakeFirst();
    // setTrust (Q3): a revoke also sets the hold, so the daily rule never promotes the member again.
    if (row === undefined || !(await setTrust(trx, row.id, !revoke)))
      throw new AdminError(EXIT_NOT_FOUND, 'user_not_found');
    await trx
      .insertInto('audit_log')
      .values({
        actor_kind: 'admin',
        actor_id: null,
        action: revoke ? 'user.untrust' : 'user.trust',
        target_kind: 'user',
        target_id: row.id,
      })
      .execute();
  });
  ctx.io.out(`user ${handle.data} ${revoke ? 'untrusted' : 'trusted'}`);
  return 0;
};
