import { z } from 'zod';
import { IsoDate, isStorable, LIMITS, PHOTO_POLICIES } from './common.ts';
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
/** The museum's `website` CHECK: https, no whitespace, 2048 characters. */
export const HttpsUrl = z
  .string()
  .max(LIMITS.url)
  .regex(/^https:\/\//)
  .refine((s) => !/\s/u.test(s) && isStorable(s), { message: 'not a url' });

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
