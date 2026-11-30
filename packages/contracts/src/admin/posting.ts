import { z } from 'zod';
import { IsoDateTime } from '../common.ts';

// The posting pause (P3c; Q11): one row, written by admins.

export const POSTING_STATES = ['open', 'paused'] as const;

export const AdminPosting = z.strictObject({
  state: z.enum(POSTING_STATES),
  changed_at: IsoDateTime.nullable(),
  changed_by_handle: z.string().nullable(),
});
export type AdminPosting = z.infer<typeof AdminPosting>;

export const AdminPostingPut = z.strictObject({ state: z.enum(POSTING_STATES) });
export type AdminPostingPut = z.infer<typeof AdminPostingPut>;
