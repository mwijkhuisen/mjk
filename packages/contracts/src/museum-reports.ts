import { z } from 'zod';
import { BAD_TEXT_CHAR, IsoDate, isStorable, LIMITS, PHOTO_POLICIES } from './common.ts';
import { reasonText } from './moderation.ts';

// "Meld een wijziging" (P3c Q7): a member reports one field of a museum. A structured value, never free text,
// plus an optional note that only the admin host shows, as text.

export const REPORT_FIELDS = [
  'museumkaart_status',
  'admission_adult_cents',
  'photo_policy',
  'website',
  'closed_on',
  'temp_closed',
] as const;
export type ReportField = (typeof REPORT_FIELDS)[number];

export const REPORT_NOTE_MAX = 500;
/**
 * A website from staff or a member, one parsed rule: no whitespace and none of the characters the text rules refuse
 * (controls, separators, bidi), then `new URL` with protocol `https:`, a host and no user or password. The value is
 * the parsed `href` (what is stored), within the `website` CHECK's 2048 characters.
 */
// The WHATWG URL parser, global in Node and in browsers; the contracts compile without DOM or Node types.
type ParsedUrl = { protocol: string; hostname: string; username: string; password: string; href: string };
declare const URL: new (input: string) => ParsedUrl;

const urlOf = (s: string): ParsedUrl | null => {
  if (/\s/u.test(s) || BAD_TEXT_CHAR.test(s) || !isStorable(s)) return null;
  try {
    return new URL(s);
  } catch {
    return null;
  }
};
export const HttpsUrl = z
  .string()
  .max(LIMITS.url)
  .transform((s, ctx) => {
    const u = urlOf(s);
    if (
      u === null ||
      u.protocol !== 'https:' ||
      u.hostname === '' ||
      u.username !== '' ||
      u.password !== '' ||
      u.href.length > LIMITS.url
    ) {
      ctx.issues.push({ code: 'custom', message: 'not a url', input: s });
      return z.NEVER;
    }
    return u.href;
  });

/** The `museum.admission_adult_cents` CHECK: 0 to 20000. */
export const Cents = z.int().min(0).max(20000);

const note = reasonText(REPORT_NOTE_MAX).optional();
const report = <F extends ReportField, V extends z.ZodType>(field: F, value: V) =>
  z.strictObject({ field: z.literal(field), value, note });

/** `closed_on` not in the future is the route's check (it needs the clock). */
export const MuseumReport = z.discriminatedUnion('field', [
  report('museumkaart_status', z.enum(['participating', 'left'])),
  report('admission_adult_cents', Cents),
  report('photo_policy', z.enum(PHOTO_POLICIES)),
  report('website', HttpsUrl),
  report('closed_on', IsoDate),
  report('temp_closed', z.boolean()),
]);
export type MuseumReport = z.output<typeof MuseumReport>;

export const MuseumReportAccepted = z.strictObject({});
