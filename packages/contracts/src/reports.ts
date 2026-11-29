import { z } from 'zod';
import { AltchaPayload, Email, HANDLE_RE, Handle, Locale } from './auth.ts';
import { BAD_TEXT_CHAR, codePoints, isStorable } from './common.ts';
import { EXPLANATION_MAX, reasonText } from './moderation.ts';

// Notices (DSA art. 16, P3c): the public report form. `appeal` is a separate flow (moderation.ts).

export const REPORT_CATEGORIES = [
  'copyright',
  'portrait',
  'privacy',
  'defamation',
  'csam',
  'threat',
  'other_illegal',
  'terms',
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];
export const REPORT_TARGET_KINDS = ['review', 'media', 'profile'] as const;
export type ReportTargetKind = (typeof REPORT_TARGET_KINDS)[number];

const NotifierName = z
  .string()
  .trim()
  .max(400)
  .refine((s) => isStorable(s) && codePoints(s) >= 1 && codePoints(s) <= 100 && !BAD_TEXT_CHAR.test(s), {
    message: 'not a name',
  });

const common = {
  category: z.enum(REPORT_CATEGORIES),
  explanation: reasonText(EXPLANATION_MAX),
  name: NotifierName.optional(),
  email: Email.optional(),
  good_faith: z.literal(true),
  altcha: AltchaPayload,
  locale: Locale,
};

export const ReportRequest = z
  .discriminatedUnion('target_kind', [
    z.strictObject({ target_kind: z.literal('review'), target_id: z.uuid(), ...common }),
    z.strictObject({ target_kind: z.literal('media'), target_id: z.uuid(), ...common }),
    z.strictObject({ target_kind: z.literal('profile'), target_id: Handle, ...common }),
  ])
  .superRefine((r, ctx) => {
    if (r.category === 'csam') return;
    for (const f of ['name', 'email'] as const)
      if (r[f] === undefined) ctx.addIssue({ code: 'custom', path: [f], message: 'required' });
  });
export type ReportRequest = z.output<typeof ReportRequest>;

export const ReportAccepted = z.strictObject({ reference: z.uuid() });
export type ReportAccepted = z.infer<typeof ReportAccepted>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `/melden?item=<kind>:<id>`: `review:<uuid>`, `media:<uuid>` or `profile:<handle>`; anything else is null. */
export function parseReportItem(s: string): { target_kind: ReportTargetKind; target_id: string } | null {
  const i = s.indexOf(':');
  if (i < 0) return null;
  const kind = s.slice(0, i);
  const id = s.slice(i + 1);
  if ((kind === 'review' || kind === 'media') && UUID_RE.test(id)) return { target_kind: kind, target_id: id };
  if (kind === 'profile' && HANDLE_RE.test(id)) return { target_kind: kind, target_id: id };
  return null;
}

export const reportItem = (kind: ReportTargetKind, id: string): string => `${kind}:${id}`;
