import { Me, TERMS_VERSION, TermsAcceptRequest } from '@mjk/contracts';
import { sql } from 'kysely';
import { toMeUser } from '../../auth/me.ts';
import { postingState } from '../../posting.ts';
import type { ApiApp, ApiDeps } from '../app.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { requireMember } from '../middleware/session.ts';
import { sendJson } from '../respond.ts';

// P3d: accepting the current terms (A§14 member level; open while posting is paused). The stored version is the
// server's own constant, never the client's string.
export function mountMeTerms(v1: ApiApp, deps: ApiDeps): void {
  const { db } = deps;
  v1.post('/me/terms', async (c) => {
    const session = requireMember(c);
    const body = await readJson(c, TermsAcceptRequest);
    if (body.version !== TERMS_VERSION) throw new ApiError('conflict');
    await db
      .updateTable('app_user')
      .set({ terms_version: TERMS_VERSION, terms_accepted_at: sql`now()` })
      .where('id', '=', session.user.id)
      .execute();
    const user = toMeUser({ ...session.user, terms_version: TERMS_VERSION });
    return sendJson(c, Me, { user, posting: await postingState(db) }, CACHE_PRIVATE);
  });
}
