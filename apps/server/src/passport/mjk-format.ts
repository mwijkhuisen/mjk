// The `mjk` v1 file (A§10): what the export job writes into `export.json` and what the `mjk` import
// reads back (only `visits` and `wishlist`; see import/mjk.ts). Bump `version` for any change that an
// old reader would misread.

import { IsoDate, IsoDateTime, MediaStateSchema, Rating, Settings, Slug } from '@mjk/contracts';
import { z } from 'zod';

/** The export's two CSV files. The CSV import reads `visits.csv` back through its column aliases. */
export const VISITS_CSV_HEADER = ['museum_id', 'museum', 'place', 'visited_on', 'note'] as const;
export const WISHLIST_CSV_HEADER = ['museum_id', 'museum', 'place', 'added_on'] as const;

const MjkMuseum = z.strictObject({
  id: z.uuid(),
  slug: Slug,
  name: z.string(),
  place: z.string().nullable(),
  wikidata_qid: z.string().nullable(),
});

const aspect = Rating.nullable();
const MjkReviewContent = {
  rating: Rating,
  collection: aspect,
  presentation: aspect,
  kid_friendly: aspect,
  accessibility: aspect,
  facilities: aspect,
  value_for_money: aspect,
  body: z.string().nullable(),
};

export const MjkExportV1 = z.strictObject({
  format: z.literal('mjk'),
  version: z.literal(1),
  exported_at: IsoDateTime,
  account: z.strictObject({
    handle: z.string(),
    display_name: z.string(),
    email: z.string(),
    created_at: IsoDateTime,
    email_verified_at: IsoDateTime.nullable(),
    age_confirmed_at: IsoDateTime.nullable(),
    terms_version: z.string().nullable(),
    terms_accepted_at: IsoDateTime.nullable(),
    settings: Settings,
    // P3d: the account's standing, all optional like the categories below (never a hash, key or secret).
    role: z.string().optional(),
    trusted_at: IsoDateTime.nullable().optional(),
    trust_hold_at: IsoDateTime.nullable().optional(),
    profile_restricted_at: IsoDateTime.nullable().optional(),
    banned_until: IsoDateTime.nullable().optional(),
    ban_reason: z.string().nullable().optional(),
    invite_id: z.uuid().nullable().optional(),
  }),
  visits: z.array(
    z.strictObject({
      museum: MjkMuseum,
      visited_on: IsoDate.nullable(),
      note: z.string().nullable(),
      source: z.enum(['manual', 'bulk', 'import']),
      created_at: IsoDateTime,
    }),
  ),
  wishlist: z.array(z.strictObject({ museum: MjkMuseum, created_at: IsoDateTime })),
  // P3a: the member's own reviews with their revisions, oldest first. Optional: the importer ignores the key and
  // an older v1 file has none.
  reviews: z
    .array(
      z.strictObject({
        museum: MjkMuseum,
        visited_on: IsoDate.nullable(),
        ...MjkReviewContent,
        state: z.enum(['visible', 'removed']),
        created_at: IsoDateTime,
        edited_at: IsoDateTime.nullable(),
        revisions: z.array(z.strictObject({ ...MjkReviewContent, created_at: IsoDateTime })),
      }),
    )
    .optional(),
  // P3b: the member's photos as metadata only (no file, key, hash or address). Optional like `reviews`.
  photos: z
    .array(
      z.strictObject({
        id: z.uuid(),
        review_id: z.uuid().nullable(),
        museum_slug: Slug,
        state: MediaStateSchema,
        created_at: IsoDateTime,
        alt_text: z.string().nullable(),
        width: z.number().int().nullable(),
        height: z.number().int().nullable(),
      }),
    )
    .optional(),
  sessions: z.array(
    z.strictObject({ host: z.string(), method: z.string(), created_at: IsoDateTime, last_used_at: IsoDateTime }),
  ),
  // P2b's passkeys: the metadata only, never the credential id or the public key.
  passkeys: z.array(
    z.strictObject({
      name: z.string().nullable(),
      transports: z.array(z.string()),
      backed_up: z.boolean(),
      created_at: IsoDateTime,
      last_used_at: IsoDateTime.nullable(),
    }),
  ),
  imports: z.array(
    z.strictObject({
      format: z.string(),
      state: z.string(),
      created_at: IsoDateTime,
      confirmed_at: IsoDateTime.nullable(),
      rows: z.array(z.unknown()),
    }),
  ),
  exports: z.array(z.strictObject({ state: z.string(), created_at: IsoDateTime, expires_at: IsoDateTime.nullable() })),
  content_ip_log: z.array(
    z.strictObject({ target_kind: z.string(), target_id: z.uuid(), ip: z.string(), created_at: IsoDateTime }),
  ),
  // P3d (A§10): the rest of what A§9 stores about the member. Optional: the importer ignores them and an older v1 file
  // has none.
  statements: z
    .array(
      z.strictObject({
        id: z.uuid(),
        created_at: IsoDateTime,
        type: z.string(),
        target_kind: z.string(),
        ground_kind: z.string().nullable(),
        ground_ref: z.string().nullable(),
        facts: z.string().nullable(),
        automated: z.boolean(),
        until: IsoDateTime.nullable(),
      }),
    )
    .optional(),
  notices_filed: z
    .array(
      z.strictObject({
        id: z.uuid(),
        target_kind: z.string(),
        target_id: z.uuid(),
        category: z.string(),
        explanation: z.string(),
        notifier_name: z.string().nullable(),
        notifier_email: z.string().nullable(),
        good_faith: z.boolean().nullable(),
        locale: z.string(),
        received_at: IsoDateTime,
        decision: z.string().nullable(),
        decided_at: IsoDateTime.nullable(),
      }),
    )
    .optional(),
  appeals: z
    .array(
      z.strictObject({
        id: z.uuid(),
        target_kind: z.string(),
        target_id: z.uuid(),
        explanation: z.string(),
        received_at: IsoDateTime,
        decision: z.string().nullable(),
        decided_at: IsoDateTime.nullable(),
      }),
    )
    .optional(),
  // Reports about the member's own content: no notifier name, address or explanation (another person's data).
  notices_about_me: z
    .array(
      z.strictObject({
        id: z.uuid(),
        target_kind: z.string(),
        target_id: z.uuid(),
        category: z.string(),
        received_at: IsoDateTime,
        decision: z.string().nullable(),
        decided_at: IsoDateTime.nullable(),
      }),
    )
    .optional(),
  change_reports: z
    .array(
      z.strictObject({
        id: z.uuid(),
        museum_slug: z.string().nullable(),
        field: z.string(),
        new: z.unknown(),
        note: z.string().nullable(),
        state: z.string(),
        created_at: IsoDateTime,
        decided_at: IsoDateTime.nullable(),
      }),
    )
    .optional(),
  // What the member did as staff; empty for an ordinary member.
  staff: z
    .strictObject({
      actions_taken: z.array(
        z.strictObject({ id: z.uuid(), type: z.string(), target_kind: z.string(), created_at: IsoDateTime }),
      ),
      changes_decided: z.array(z.strictObject({ id: z.uuid(), decided_at: IsoDateTime.nullable() })),
      lists_published: z.array(z.strictObject({ id: z.uuid(), published_on: IsoDate })),
      invites_created: z.array(z.strictObject({ id: z.uuid(), created_at: IsoDateTime })),
      photos_decided: z.array(z.strictObject({ id: z.uuid(), decided_at: IsoDateTime.nullable() })),
      posting_changed: z.array(z.strictObject({ changed_at: IsoDateTime })),
    })
    .optional(),
  // Audit rows the member acted in or that name them; never the detail or another member's id.
  audit: z
    .array(
      z.strictObject({
        id: z.string(),
        at: IsoDateTime,
        action: z.string(),
        actor_kind: z.string(),
        target_kind: z.string().nullable(),
      }),
    )
    .optional(),
});
export type MjkExportV1 = z.infer<typeof MjkExportV1>;
