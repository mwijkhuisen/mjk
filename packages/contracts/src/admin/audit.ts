import { z } from 'zod';
import { IsoDateTime } from '../common.ts';
import { Limit } from '../queries.ts';

// The audit log, read by admins (P3c). Ids are bigints, so they travel as decimal strings.

// At most bigint's maximum: a larger value would fail its cast in SQL, and PostgreSQL logs a failed cast's value.
const BigId = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/, { abort: true })
  .refine((s) => BigInt(s) <= 9_223_372_036_854_775_807n);

export const AdminAuditQuery = z.strictObject({ before: BigId.optional(), limit: Limit });
export type AdminAuditQuery = z.infer<typeof AdminAuditQuery>;

export const AdminAuditItem = z.strictObject({
  id: BigId,
  at: IsoDateTime,
  actor_handle: z.string().nullable(),
  actor_kind: z.enum(['user', 'moderator', 'admin', 'system']),
  action: z.string().max(100),
  target_kind: z.string().max(100).nullable(),
  target_id: z.string().max(100).nullable(),
  detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});
export type AdminAuditItem = z.infer<typeof AdminAuditItem>;

export const AdminAuditList = z.strictObject({ items: z.array(AdminAuditItem), next_before: BigId.nullable() });
export type AdminAuditList = z.infer<typeof AdminAuditList>;
