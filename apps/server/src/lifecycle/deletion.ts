import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import type { AppKeys } from '../auth/keys.ts';
import { settingsOf } from '../auth/me.ts';
import type { Db } from '../db/kysely.ts';
import { enqueueMailDeletionOwner, enqueueMailNotice } from '../mail/payloads.ts';
import type { MediaJobDeps } from '../media/publish.ts';
import { deleteRemovedMedia } from '../media/remove.ts';
import { enqueueStats } from '../reviews/stats-queue.ts';
import { enqueueIn } from '../worker/queue.ts';
import { JobError, type JobHandler } from '../worker/types.ts';

// Account deletion (A§13.5, D10). Two halves:
//   - requestDeletion, in the caller's transaction (the api's POST /me/deletion, the admin CLI's replay): the account
//     turns `deleted` with the member's choice, every session goes at once, one audit row, and the job is queued.
//     From that commit on no member route serves the account (the session middleware loads `active` only).
//   - the `account_delete` job, as mjk_worker: (a) every photo, its R2 keys, quarantine copies and original (outside
//     the database, so before the rows; media.user_id is RESTRICT), (b) one transaction: delete_account() (the
//     SECURITY DEFINER function of 20261205000002, which refuses an account that is not `deleted`), the recompute,
//     the audit row and the two mails, (c) the export bundles on disk (copies of originals). It resolves
//     'consumed', so its own row, which names the member, goes too. Idempotent: an account that is gone is done.
// Logs hold the fixed codes of JobError only: never an address, a handle or an id-to-email pair.

export const ACCOUNT_DELETE_JOB = 'account_delete';

export type DeletionChoice = 'all' | 'keep';
export type DeletionActor = { kind: 'user'; id: string } | { kind: 'system' };

const Payload = z.strictObject({ user_id: z.uuid(), replay: z.literal(true).optional() });

/**
 * Turns the account `deleted` with `choice` and queues its job, in the caller's transaction. A member deletes only
 * their own active account; the system (the CLI: a restore's replay, a banned member's request by email) also a
 * banned one, and re-queues an account that is already `deleted` (with its stored choice). `replay` marks a
 * deletion re-applied after a restore: the member and the owner were mailed the first time.
 */
export async function requestDeletion(
  trx: Db,
  a: { userId: string; choice: DeletionChoice; actor: DeletionActor; replay?: boolean },
): Promise<'requested' | 'queued' | 'absent'> {
  const from = a.actor.kind === 'user' ? ['active'] : ['active', 'banned'];
  const flipped = await trx
    .updateTable('app_user')
    .set({ status: 'deleted', deletion_choice: a.choice, deleted_at: sql<Date>`now()` })
    .where('id', '=', a.userId)
    .where('status', 'in', from)
    .returning('deletion_choice')
    .executeTakeFirst();
  let choice: string | null | undefined = flipped?.deletion_choice;
  if (flipped === undefined) {
    if (a.actor.kind === 'user') return 'absent';
    const row = await trx
      .selectFrom('app_user')
      .select(['status', 'deletion_choice'])
      .where('id', '=', a.userId)
      .executeTakeFirst();
    if (row === undefined || row.status !== 'deleted') return 'absent';
    choice = row.deletion_choice;
  }
  await trx.deleteFrom('session').where('user_id', '=', a.userId).execute();
  await writeAudit(trx, {
    actorId: a.actor.kind === 'user' ? a.actor.id : null,
    actorKind: a.actor.kind,
    action: 'user.delete',
    targetKind: 'user',
    targetId: a.userId,
    detail: { choice: choice ?? null, ...(a.replay === true ? { replay: true } : {}) },
  });
  await enqueueIn(trx, ACCOUNT_DELETE_JOB, { user_id: a.userId, ...(a.replay === true ? { replay: true } : {}) }, {});
  return flipped === undefined ? 'queued' : 'requested';
}

export type AccountDeleteDeps = MediaJobDeps & { keys: AppKeys; exportsDir: string };

/** SQLSTATE of the function's two refusals (P0001: a photo appeared since (a), P0002: not a `deleted` account). */
function refusal(err: unknown): JobError | undefined {
  const code = (err as { code?: unknown }).code;
  if (code === 'P0001') return new JobError('account_media_left');
  if (code === 'P0002') return new JobError('account_not_deleted', { retry: false });
  return undefined;
}

export function accountDeleteJob(d: AccountDeleteDeps): JobHandler {
  return async (payload, { signal }) => {
    const p = Payload.safeParse(payload);
    if (!p.success) throw new JobError('account_payload_invalid', { retry: false });
    const { user_id: id, replay } = p.data;
    const { db } = d;
    const u = await db
      .selectFrom('app_user')
      .select(['email', 'status', 'deletion_choice', 'settings'])
      .where('id', '=', id)
      .executeTakeFirst();
    // Gone already (a retry, a second job), or never asked for: nothing to do.
    if (u === undefined || u.status !== 'deleted' || u.deletion_choice === null) return 'consumed';
    const choice = u.deletion_choice;

    // (a) The photos, every state: every R2 key (published or not), the quarantine copies, the original and the row.
    await db
      .updateTable('media')
      .set({ state: 'removed' })
      .where('user_id', '=', id)
      .where('state', '<>', 'removed')
      .execute();
    const photos = await db.selectFrom('media').select('id').where('user_id', '=', id).execute();
    for (const ph of photos) await deleteRemovedMedia(d, ph.id, signal, { allKeys: true });
    const bundles = await db.selectFrom('data_export').select('id').where('user_id', '=', id).execute();

    // (b) The rows, the recompute, the record and the mails, together.
    await db.transaction().execute(async (trx) => {
      try {
        await sql`SELECT public.delete_account(${id}::uuid)`.execute(trx);
      } catch (err) {
        throw refusal(err) ?? err;
      }
      await enqueueStats(trx);
      await writeAudit(trx, {
        actorId: null,
        actorKind: 'system',
        action: 'user.erased',
        targetKind: 'user',
        targetId: id,
        detail: { choice },
      });
      if (replay === true) return;
      // The confirmation's address is sealed in its job (A§9): the account row is gone once this commits.
      await enqueueMailNotice(trx, d.keys, {
        userId: id,
        to: u.email,
        locale: settingsOf(u.settings).locale,
        notice: 'account_deleted',
      });
      // The owner's line for a restore's replay (Q4): the id, the time and the choice, nothing else.
      await enqueueMailDeletionOwner(trx, { userId: id, choice: choice === 'keep' ? 'keep' : 'all', at: new Date() });
    });

    // (c) The export bundles hold copies of originals. Only the worker writes this directory (the api reads it),
    // so a recursive rm is safe here; the purge's sweep of bundles without a row is the backstop.
    for (const b of bundles) await rm(join(d.exportsDir, b.id), { recursive: true, force: true });
    return 'consumed';
  };
}
