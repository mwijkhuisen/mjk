import { z } from 'zod';
import { Handle } from '../auth.ts';
import { Cursor } from '../common.ts';
import { Limit } from '../queries.ts';

// The admin queue (P3c): the counts for the dashboard and the pending photos.

const Age = z.int().min(0).nullable();

export const AdminQueueSummary = z.strictObject({
  photos: z.strictObject({ count: z.int().min(0), oldest_age_s: Age }),
  notices: z.strictObject({ count: z.int().min(0), urgent: z.int().min(0), oldest_age_s: Age }),
  changes: z.strictObject({ count: z.int().min(0), reports: z.int().min(0), oldest_age_s: Age }),
  /** Null for a moderator: the match queue is an admin's. */
  matches: z.strictObject({ count: z.int().min(0) }).nullable(),
  /** Null for a moderator: appeals are an admin's. */
  appeals: z.strictObject({ count: z.int().min(0) }).nullable(),
});
export type AdminQueueSummary = z.infer<typeof AdminQueueSummary>;

export const AdminPhotoQueueQuery = z.strictObject({ cursor: Cursor.optional(), limit: Limit });
export type AdminPhotoQueueQuery = z.infer<typeof AdminPhotoQueueQuery>;

export const AdminPhotoQueueItem = z.strictObject({
  id: z.uuid(),
  review_id: z.uuid(),
  museum_name: z.string(),
  author_handle: Handle.nullable(),
  alt_text: z.string().nullable(),
  width: z.int().min(1),
  height: z.int().min(1),
  age_s: z.int().min(0),
  /** How many of the author's photos are approved. */
  author_approved: z.int().min(0),
});
export type AdminPhotoQueueItem = z.infer<typeof AdminPhotoQueueItem>;

export const AdminPhotoQueue = z.strictObject({ items: z.array(AdminPhotoQueueItem), next_cursor: Cursor.nullable() });
export type AdminPhotoQueue = z.infer<typeof AdminPhotoQueue>;
