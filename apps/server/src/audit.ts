import type { Db } from './db/kysely.ts';

// One `audit_log` row (A§8): who did what to which target, with codes and ids only in `detail`,
// never content, an address or a secret (invariant 8). `at` is the column's default: no login may
// set it (P3c), so nothing can backdate a row into the 3-year purge. Each admin write and each
// moderation request writes exactly one row, inside its own transaction.

export type AuditActorKind = 'user' | 'moderator' | 'admin' | 'system';

export type AuditRow = {
  actorId: string | null;
  actorKind: AuditActorKind;
  /** A fixed code, `^[a-z_.]{1,60}$` (the table's CHECK). */
  action: string;
  targetKind: string | null;
  targetId: string | null;
  detail?: Readonly<Record<string, string | number | boolean | null>>;
};

export async function writeAudit(trx: Db, r: AuditRow): Promise<void> {
  await trx
    .insertInto('audit_log')
    .values({
      actor_id: r.actorId,
      actor_kind: r.actorKind,
      action: r.action,
      target_kind: r.targetKind,
      target_id: r.targetId,
      detail: JSON.stringify(r.detail ?? {}),
    })
    .execute();
}
