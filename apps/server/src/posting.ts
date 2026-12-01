import { ApiError } from './api/errors.ts';
import type { Db } from './db/kysely.ts';

// The posting pause (P3c; owner Q11): one `posting` row, written by admins, read on every call (no cache), so a
// pause takes effect on the next request in every api process. It stops what creates public content: sign-up,
// reviews and their edits, uploads, photo descriptions and a rated import. Sign-in, the passport, export,
// deletion, reports and appeals stay open.

export type PostingState = 'open' | 'paused';

export async function postingState(db: Db): Promise<PostingState> {
  const row = await db.selectFrom('posting').select('state').executeTakeFirst();
  return row?.state === 'paused' ? 'paused' : 'open';
}

/** Throws 503 `unavailable` while posting is paused. Call it after the session and contract checks, before any write. */
export async function assertPostingOpen(db: Db): Promise<void> {
  if ((await postingState(db)) === 'paused') throw new ApiError('unavailable');
}
