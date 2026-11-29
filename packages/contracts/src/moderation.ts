import { z } from 'zod';
import { Locale } from './auth.ts';
import { BAD_TEXT_CHAR, codePoints, IsoDateTime, isStorable } from './common.ts';
import { normaliseReviewBody } from './reviews.ts';

// Moderation (P3c): the lists shared by the member's side and the admin API, appeals and statements of reasons.

export const ACTION_TYPES = ['approve', 'reject', 'remove', 'restrict', 'ban', 'unban', 'restore'] as const;
export type ActionType = (typeof ACTION_TYPES)[number];
/** The actions that carry a statement of reasons (DSA art. 17). */
export const SOR_TYPES = ['reject', 'remove', 'restrict', 'ban'] as const;
export type SorType = (typeof SOR_TYPES)[number];
export const GROUND_KINDS = ['law', 'terms'] as const;
export type GroundKind = (typeof GROUND_KINDS)[number];
export const GROUNDS = {
  law: ['copyright', 'portrait_right', 'privacy', 'defamation', 'csam', 'threat', 'other_illegal'],
  terms: ['spam', 'offensive', 'off_topic', 'not_own_work', 'recognisable_people', 'artwork', 'other_terms'],
} as const;
/** A valid (kind, ref) pair. */
export type Ground = { [K in GroundKind]: { kind: K; ref: (typeof GROUNDS)[K][number] } }[GroundKind];
export const isGround = (kind: string, ref: string): boolean =>
  (GROUND_KINDS as readonly string[]).includes(kind) &&
  (GROUNDS[kind as GroundKind] as readonly string[]).includes(ref);
export const ACTION_TARGETS = ['review', 'media', 'profile', 'user'] as const;
export type ActionTarget = (typeof ACTION_TARGETS)[number];
/** Six months, in days: how long a member may appeal (DSA art. 20). */
export const APPEAL_WINDOW_DAYS = 183;

/** An appeal reference: 67 characters of base64url (the decision's secret). */
export const REFERENCE = z.string().regex(/^[A-Za-z0-9_-]{67}$/);

export const EXPLANATION_MAX = 5000;

/** The review-body text rule with a cap: normalised, storable, no control or bidi character, 1 to `max` code points. */
export const reasonText = (max: number) =>
  z
    .string()
    .max(4 * max)
    .transform((s, ctx) => {
      const t = normaliseReviewBody(s);
      if (t === null || !isStorable(t) || codePoints(t) > max || BAD_TEXT_CHAR.test(t.replaceAll('\n', ''))) {
        ctx.issues.push({ code: 'custom', message: 'not text', input: s });
        return z.NEVER;
      }
      return t;
    });

export const AppealRequest = z.strictObject({
  reference: REFERENCE,
  explanation: reasonText(EXPLANATION_MAX),
  locale: Locale,
});
export type AppealRequest = z.output<typeof AppealRequest>;
export const AppealAccepted = z.strictObject({});

export const Statement = z.strictObject({
  id: z.uuid(),
  created_at: IsoDateTime,
  type: z.enum(SOR_TYPES),
  target_kind: z.enum(ACTION_TARGETS),
  ground_kind: z.enum(GROUND_KINDS),
  ground_ref: z.string().min(1).max(40),
  facts: z.string().max(8000).nullable(),
  automated: z.boolean(),
  until: IsoDateTime.nullable(),
  appeal: z.strictObject({ reference: REFERENCE, until: IsoDateTime }).nullable(),
});
export type Statement = z.infer<typeof Statement>;

export const MeModeration = z.strictObject({ items: z.array(Statement) });
export type MeModeration = z.infer<typeof MeModeration>;
