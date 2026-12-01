import { z } from 'zod';
import { EMAIL_MAX, HANDLE_RE, Handle, Role } from '../auth.ts';
import { BAD_TEXT_CHAR, IsoDateTime } from '../common.ts';
import { AdminAction } from './moderation.ts';

// Admin user lookup, detail and the role and trust change (P3c; Q2).

const STATUSES = ['active', 'banned', 'deleted'] as const;

/** An exact handle or an email address: trimmed, no control character. */
export const AdminUserQuery = z.strictObject({
  q: z
    .string()
    .trim()
    .min(1)
    .max(EMAIL_MAX)
    .refine((s) => !BAD_TEXT_CHAR.test(s), { message: 'control character' })
    .refine((s) => HANDLE_RE.test(s) || z.email().safeParse(s).success, { message: 'not a handle or an email' }),
});
export type AdminUserQuery = z.infer<typeof AdminUserQuery>;

export const AdminUserSummary = z.strictObject({
  id: z.uuid(),
  handle: Handle,
  display_name: z.string().nullable(),
  role: Role,
  status: z.enum(STATUSES),
});
export type AdminUserSummary = z.infer<typeof AdminUserSummary>;

export const AdminUserList = z.strictObject({ items: z.array(AdminUserSummary).max(1) });
export type AdminUserList = z.infer<typeof AdminUserList>;

const Count = z.int().min(0);

export const AdminUserDetail = z.strictObject({
  id: z.uuid(),
  handle: Handle,
  display_name: z.string().nullable(),
  /** Admins only. */
  email: z.string().nullable(),
  role: Role,
  status: z.enum(STATUSES),
  banned_until: IsoDateTime.nullable(),
  ban_reason: z.string().nullable(),
  trusted_at: IsoDateTime.nullable(),
  trust_hold_at: IsoDateTime.nullable(),
  profile_restricted_at: IsoDateTime.nullable(),
  created_at: IsoDateTime,
  approved_photos: Count,
  pending_photos: Count,
  reviews: Count,
  /** The member's own, newest 20. */
  actions: z.array(AdminAction).max(20),
});
export type AdminUserDetail = z.infer<typeof AdminUserDetail>;

/** Exactly one of a role change (admins) and a trust change (staff). */
export const AdminUserPatch = z
  .strictObject({ role: Role.optional(), trusted: z.boolean().optional() })
  .superRefine((p, ctx) => {
    if ((p.role === undefined) === (p.trusted === undefined))
      ctx.addIssue({ code: 'custom', path: ['role'], message: 'exactly one of role and trusted' });
  });
export type AdminUserPatch = z.output<typeof AdminUserPatch>;
