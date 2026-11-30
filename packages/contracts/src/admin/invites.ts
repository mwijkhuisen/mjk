import { z } from 'zod';
import { Email, Locale } from '../auth.ts';
import { Cursor, IsoDateTime } from '../common.ts';
import { Limit } from '../queries.ts';

// Admin invites (P3c): the same rules as `admin invite create` (apps/server/src/admin/invite.ts).

export const AdminInviteCreate = z.strictObject({
  uses: z.int().min(1).max(1000).prefault(1),
  days: z.int().min(1).max(365).prefault(14),
  email: Email.optional(),
  locale: Locale.prefault('nl'),
  /** No personal data: no control or format character, no line separator and no `@` (A§8). */
  note: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[^\p{Cc}\p{Cf}\u{2028}\u{2029}@]*$/u, { message: 'not allowed in a note' })
    .optional(),
});
export type AdminInviteCreate = z.output<typeof AdminInviteCreate>;

/** The code is shown once. */
export const AdminInviteCreated = z.strictObject({
  id: z.uuid(),
  code: z.string().min(1),
  expires_at: IsoDateTime,
  max_uses: z.int().min(1),
});
export type AdminInviteCreated = z.infer<typeof AdminInviteCreated>;

export const AdminInviteQuery = z.strictObject({ cursor: Cursor.optional(), limit: Limit });
export type AdminInviteQuery = z.infer<typeof AdminInviteQuery>;

export const AdminInviteItem = z.strictObject({
  id: z.uuid(),
  note: z.string().nullable(),
  max_uses: z.int().min(1),
  uses: z.int().min(0),
  expires_at: IsoDateTime,
  created_at: IsoDateTime,
  created_by_handle: z.string().nullable(),
  state: z.enum(['open', 'used', 'expired']),
});
export type AdminInviteItem = z.infer<typeof AdminInviteItem>;

export const AdminInviteList = z.strictObject({ items: z.array(AdminInviteItem), next_cursor: Cursor.nullable() });
export type AdminInviteList = z.infer<typeof AdminInviteList>;
