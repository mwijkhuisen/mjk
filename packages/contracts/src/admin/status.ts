import { z } from 'zod';
import { IsoDateTime } from '../common.ts';
import { AdminSyncRun } from './curation.ts';

// The status panel (P3c K5): codes and counts only. No path, address, email, secret or free text.

/** The worker's healthchecks ping is green while the newest applied sync finished within this many days; the
 * status panel uses the same number. */
export const SYNC_MAX_AGE_DAYS = 8;

const Count = z.int().min(0);
const Code = z.string().regex(/^[a-z_]{1,40}$/);
const Age = Count.nullable();

/** The last backup or drill from `guard/<name>`; a missing or malformed file is `unknown`. */
const Mark = z.discriminatedUnion('known', [
  z.strictObject({ known: z.literal(true), at: IsoDateTime, result: Code }),
  z.strictObject({ known: z.literal(false) }),
]);

export const AdminStatus = z.strictObject({
  jobs: z.array(z.strictObject({ kind: Code, state: Code, count: Count })),
  failed: z.array(z.strictObject({ kind: Code, last_error: Code.nullable(), count: Count })),
  sync_runs: z.array(AdminSyncRun).max(5),
  backup: Mark,
  drill: Mark,
  disk: z.discriminatedUnion('known', [
    z.strictObject({
      known: z.literal(true),
      free_pct: z.number().min(0).max(100),
      checked: IsoDateTime,
      under_guard: z.boolean(),
    }),
    z.strictObject({ known: z.literal(false) }),
  ]),
  queues: z.strictObject({
    photos: Age,
    notices: Age,
    changes: Age,
    /** Null for a moderator: the match queue is an admin's. */
    matches: Age.nullable(),
  }),
  mail: z.strictObject({ count: Count, cap: Count.nullable(), near: z.boolean() }),
});
export type AdminStatus = z.infer<typeof AdminStatus>;
