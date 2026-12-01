import { Accepted, DeletionRequest } from '@mjk/contracts';
import { checkCode, consumeCode, issueCode } from '../../auth/codes.ts';
import { BUCKETS, codeEmailLimits, enforce, hitIp } from '../../auth/limiter.ts';
import { settingsOf } from '../../auth/me.ts';
import { CLEAR_COOKIE } from '../../auth/session.ts';
import { requestDeletion } from '../../lifecycle/deletion.ts';
import type { ApiApp, ApiDeps } from '../app.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { hostClass, requireMember } from '../middleware/session.ts';
import { sendJson } from '../respond.ts';
import { reserveCodeCheck } from './auth.ts';

// Account deletion (A§13.5, D10): a fresh `delete` code to the member's own address, then the code and the choice.
// The session replaces the ALTCHA of /auth/code. Over the site-wide failure threshold, /auth/code/verify wants an
// ALTCHA; a member has none, so reserveCodeCheck's 400 `altcha` stands (as /me/email/verify) and they retry later.

/** Deletion exists on the public host only (the admin host's member routes answer 404). */
const publicOnly = (c: Parameters<typeof hostClass>[0], site: NonNullable<ApiDeps['site']>) => {
  if (hostClass(c, site) !== 'public') throw new ApiError('not_found');
};

const accepted = (c: Parameters<typeof sendJson>[0], cookie?: string) => {
  if (cookie !== undefined) c.header('Set-Cookie', cookie);
  return sendJson(c, Accepted, { accepted: true }, CACHE_PRIVATE, 202);
};

export function mountMeDeletion(v1: ApiApp, deps: ApiDeps): void {
  const { db, keys, site } = deps;
  if (keys === undefined || site === undefined) throw new Error('me_deletion_needs_keys_and_site');

  v1.post('/me/deletion/code', async (c) => {
    publicOnly(c, site);
    const { user } = requireMember(c);
    enforce(deps.logger, BUCKETS.codePrefix, await hitIp(db, BUCKETS.codePrefix, c.var.client));
    await codeEmailLimits(db, deps.logger, keys, 'public', c.var.client, user.email);
    await db
      .transaction()
      .execute((trx) =>
        issueCode(trx, keys, { email: user.email, purpose: 'delete', locale: settingsOf(user.settings).locale }),
      );
    return accepted(c);
  });

  v1.post('/me/deletion', async (c) => {
    publicOnly(c, site);
    const { user } = requireMember(c);
    const body = await readJson(c, DeletionRequest);
    const refund = await reserveCodeCheck(c, { ...deps, keys }, 'public', undefined);
    const checked = await checkCode(db, keys, { email: user.email, purpose: 'delete', code: body.code });
    // 422, never 401: the member is still signed in.
    if (!checked.ok) throw new ApiError('invalid', ['code']);
    await refund();
    await db.transaction().execute(async (trx) => {
      if (!(await consumeCode(trx, checked.id))) throw new ApiError('invalid', ['code']);
      const done = await requestDeletion(trx, {
        userId: user.id,
        choice: body.choice,
        actor: { kind: 'user', id: user.id },
      });
      if (done === 'absent') throw new ApiError('unauthorized');
    });
    return accepted(c, CLEAR_COOKIE);
  });
}
