import { z } from 'zod';
import { Handle } from '../auth.ts';
import {
  CategorySchema,
  CbsCode,
  Cursor,
  IsoDate,
  IsoDateTime,
  isStorable,
  Lat,
  LIMITS,
  Lon,
  MuseumkaartStatusSchema,
  PhotoPolicySchema,
  Slug,
} from '../common.ts';
import { Cents, HttpsUrl } from '../museum-reports.ts';
import { Limit, Q } from '../queries.ts';

// Curation on the admin host (P3c PR 3): museums by hand, the change queue, sync runs, the match queue and the
// Museumkaart list. The rules mirror `museum` in db/migrations/20261102000002_museums.sql and `EDITABLE`,
// `PINNABLE_FIELDS` of apps/server/src/museums (a server test compares the lists).

/** `PINNABLE_FIELDS` (fields.ts): the source-fed columns, `wikidata_qid` excluded. */
export const PINNABLE = [
  'rce_id',
  'name',
  'name_en',
  'description_nl',
  'description_en',
  'lat',
  'lon',
  'website',
  'street',
  'house_number',
  'postcode',
  'place',
  'municipality_code',
  'registered',
  'museumnl_url',
  'categories',
  'closed_on',
  'commons_file',
] as const;
export type Pinnable = (typeof PINNABLE)[number];

const text = (max: number) => z.string().min(1).max(max).refine(isStorable);

// ---- Museums --------------------------------------------------------------------------------------

export const AdminMuseumListQuery = z.strictObject({ q: Q.optional(), cursor: Cursor.optional(), limit: Limit });
export type AdminMuseumListQuery = z.infer<typeof AdminMuseumListQuery>;

export const AdminMuseumItem = z.strictObject({
  id: z.uuid(),
  slug: Slug,
  name: z.string(),
  place: z.string().nullable(),
  wikidata_qid: z.string().nullable(),
  museumkaart_status: MuseumkaartStatusSchema,
  hidden: z.boolean(),
});
export type AdminMuseumItem = z.infer<typeof AdminMuseumItem>;

export const AdminMuseumList = z.strictObject({ items: z.array(AdminMuseumItem), next_cursor: Cursor.nullable() });
export type AdminMuseumList = z.infer<typeof AdminMuseumList>;

export const AdminMuseumDetail = AdminMuseumItem.extend({
  rce_id: z.string().nullable(),
  municipality_code: CbsCode.nullable(),
  website: z.string().nullable(),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  categories: z.array(CategorySchema),
  mk_since: IsoDate.nullable(),
  mk_until: IsoDate.nullable(),
  mk_last_verified_at: IsoDateTime.nullable(),
  admission_adult_cents: Cents.nullable(),
  price_verified_at: IsoDateTime.nullable(),
  photo_policy: PhotoPolicySchema,
  closed_on: IsoDate.nullable(),
  temp_closed: z.boolean(),
  temp_closed_until: IsoDate.nullable(),
  pinned_fields: z.array(z.enum(PINNABLE)),
  review_count: z.int().min(0),
  pending_changes: z.int().min(0),
});
export type AdminMuseumDetail = z.infer<typeof AdminMuseumDetail>;

const dateNull = IsoDate.nullable();
const stampNull = IsoDateTime.nullable();

/**
 * The EDITABLE fields (curation.ts), each with its CHECK, and `pinned_fields` to add or remove. At least one key.
 * Mirrored CHECKs between keys of the same body: `museum_mk_period_check`, `museum_mk_left_check` (status `left`
 * needs `mk_until` in the same body unless the row has one: the route checks the stored row) and
 * `museum_temp_closed_check`. The route checks the rest against the stored row.
 */
export const AdminMuseumPatch = z
  .strictObject({
    museumkaart_status: MuseumkaartStatusSchema,
    mk_since: dateNull,
    mk_until: dateNull,
    mk_last_verified_at: stampNull,
    admission_adult_cents: Cents.nullable(),
    price_verified_at: stampNull,
    photo_policy: PhotoPolicySchema,
    closed_on: dateNull,
    temp_closed: z.boolean(),
    temp_closed_until: dateNull,
    hidden: z.boolean(),
    pinned_fields: z
      .strictObject({
        add: z.array(z.enum(PINNABLE)).max(PINNABLE.length).optional(),
        remove: z.array(z.enum(PINNABLE)).max(PINNABLE.length).optional(),
      })
      .refine((p) => p.add !== undefined || p.remove !== undefined, { message: 'empty' })
      .refine((p) => !(p.add ?? []).some((f) => (p.remove ?? []).includes(f)), { message: 'add and remove' }),
  })
  .partial()
  .superRefine((p, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (Object.keys(p).length === 0) ctx.addIssue({ code: 'custom', message: 'empty' });
    if (p.mk_since && p.mk_until && p.mk_until < p.mk_since) bad('mk_until', 'before mk_since');
    if (p.museumkaart_status === 'left' && p.mk_until === null) bad('mk_until', 'left needs mk_until');
    if (p.temp_closed === false && p.temp_closed_until) bad('temp_closed_until', 'not temp_closed');
  });
export type AdminMuseumPatch = z.infer<typeof AdminMuseumPatch>;

/** A museum by hand: no QID, no RCE id; the slug comes from the name. */
export const AdminMuseumCreate = z.strictObject({
  name: text(LIMITS.label),
  place: text(LIMITS.place),
  municipality_code: CbsCode,
  lat: Lat,
  lon: Lon,
  website: HttpsUrl.optional(),
  categories: z.array(CategorySchema).max(6).optional(),
});
export type AdminMuseumCreate = z.infer<typeof AdminMuseumCreate>;

// ---- The change queue -----------------------------------------------------------------------------

/** What `museum_change.old` and `.new` hold: a JSON scalar or a small array of strings. */
export const ChangeValue = z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string()).max(20)]);
export type ChangeValue = z.infer<typeof ChangeValue>;

export const CHANGE_ORIGINS = ['sync', 'admin', 'report'] as const;

export const AdminChangeQuery = z.strictObject({
  origin: z.enum(CHANGE_ORIGINS).optional(),
  cursor: Cursor.optional(),
  limit: Limit,
});
export type AdminChangeQuery = z.infer<typeof AdminChangeQuery>;

export const AdminChangeItem = z.strictObject({
  id: z.uuid(),
  museum_id: z.uuid(),
  museum_name: z.string(),
  field: z.string().min(1).max(40),
  old: ChangeValue,
  new: ChangeValue,
  origin: z.enum(CHANGE_ORIGINS),
  source: z.enum(['wikidata', 'rce']).nullable(),
  /** A report only. The handle, never an email. */
  reporter_handle: Handle.nullable(),
  /** A report only; plain text, shown as text. */
  note: z.string().max(2000).nullable(),
  created_at: IsoDateTime,
  age_s: z.int().min(0),
});
export type AdminChangeItem = z.infer<typeof AdminChangeItem>;

export const AdminChangeList = z.strictObject({ items: z.array(AdminChangeItem), next_cursor: Cursor.nullable() });
export type AdminChangeList = z.infer<typeof AdminChangeList>;

export const PRESENCE_CHOICES = ['keep', 'hide', 'close'] as const;

/** Apply a change. A `presence` change needs a `choice`; `close` needs the date (not in the future: the route). */
export const AdminChangeApply = z
  .strictObject({ choice: z.enum(PRESENCE_CHOICES).optional(), date: IsoDate.optional() })
  .superRefine((b, ctx) => {
    if (b.choice === 'close' && b.date === undefined)
      ctx.addIssue({ code: 'custom', path: ['date'], message: 'needs a date' });
    if (b.choice !== 'close' && b.date !== undefined)
      ctx.addIssue({ code: 'custom', path: ['date'], message: 'only for close' });
  });
export type AdminChangeApply = z.infer<typeof AdminChangeApply>;

export const AdminChangeReject = z.strictObject({});

/** The answer of apply and reject: what became of the change (a kept presence change is `rejected`). */
export const AdminChangeDone = z.strictObject({ outcome: z.enum(['applied', 'rejected']) });

// ---- Sync runs and the match queue ----------------------------------------------------------------

/** `museum_sync_run.id` is a bigint: it travels as a decimal string. */
export const RunId = z.string().regex(/^[1-9][0-9]{0,17}$/);

/** One entry of `museum_sync_run.counts` as the sync writes it (`logFields`): flat, a count, a code, a flag or null. */
const RunCount = z.union([z.number().min(0), z.string().regex(/^[a-z_]{1,40}$/), z.boolean(), z.null()]);

export const AdminSyncRun = z.strictObject({
  id: RunId,
  mode: z.enum(['seed', 'sync']),
  started_at: IsoDateTime,
  finished_at: IsoDateTime.nullable(),
  wikidata_rows: z.int().min(0).nullable(),
  rce_rows: z.int().min(0).nullable(),
  outcome: z.enum(['applied', 'refused', 'failed']).nullable(),
  code: z
    .string()
    .regex(/^[a-z_]{1,40}$/)
    .nullable(),
  accept_drop: z.enum(['wikidata', 'rce']).nullable(),
  accept_changes: z.boolean(),
  counts: z.record(z.string().max(40), RunCount),
});
export type AdminSyncRun = z.infer<typeof AdminSyncRun>;

export const AdminSyncRunList = z.strictObject({ items: z.array(AdminSyncRun).max(50) });
export type AdminSyncRunList = z.infer<typeof AdminSyncRunList>;

export const AdminSyncRunDetail = AdminSyncRun.extend({ changes: z.array(AdminChangeItem).max(200) });
export type AdminSyncRunDetail = z.infer<typeof AdminSyncRunDetail>;

export const MATCH_REASONS = ['no_candidate', 'ambiguous', 'qid_conflict', 'qid_link', 'duplicate'] as const;
const SOURCES = ['wikidata', 'rce'] as const;

export const AdminMatchQuery = z.strictObject({ cursor: Cursor.optional(), limit: Limit });
export type AdminMatchQuery = z.infer<typeof AdminMatchQuery>;

export const AdminMatchItem = z.strictObject({
  source: z.enum(SOURCES),
  external_id: z.string().min(1).max(64),
  reason: z.enum(MATCH_REASONS).nullable(),
  /** The payload summary: name and place, plain text. */
  name: z.string().nullable(),
  place: z.string().nullable(),
  fetched_at: IsoDateTime,
  candidates: z
    .array(z.strictObject({ id: z.uuid(), slug: Slug, name: z.string(), place: z.string().nullable() }))
    .max(20),
});
export type AdminMatchItem = z.infer<typeof AdminMatchItem>;

export const AdminMatchList = z.strictObject({ items: z.array(AdminMatchItem), next_cursor: Cursor.nullable() });
export type AdminMatchList = z.infer<typeof AdminMatchList>;

/** `museum` is the target's id; `new` and `ignore` take none. */
/** The CLI's `match resolve` choices: link to a museum (`--museum M`, with `--replace-qid` when it has another QID), a new museum, or ignore. */
export const AdminMatchResolve = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('museum'), museum: z.uuid(), replace_qid: z.boolean().optional() }),
  z.strictObject({ action: z.literal('new') }),
  z.strictObject({ action: z.literal('ignore') }),
]);
export type AdminMatchResolve = z.infer<typeof AdminMatchResolve>;

// ---- The Museumkaart list -------------------------------------------------------------------------

export const AdminListVersion = z.strictObject({
  id: z.uuid(),
  published_on: IsoDate,
  /** N: the members of the version. */
  n: z.int().min(0),
  published_by: Handle.nullable(),
});
export type AdminListVersion = z.infer<typeof AdminListVersion>;

export const AdminListVersions = z.strictObject({ items: z.array(AdminListVersion).max(50) });
export type AdminListVersions = z.infer<typeof AdminListVersions>;

/** Not in the future and not older than the newest version: the route checks both. */
export const AdminListVersionCreate = z.strictObject({ published_on: IsoDate.optional() });
export type AdminListVersionCreate = z.infer<typeof AdminListVersionCreate>;
