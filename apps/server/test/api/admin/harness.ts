import { webcrypto } from 'node:crypto';
import { sign } from 'hono/utils/jwt/jwt';
import { HttpResponse, http } from 'msw';
import { beforeEach } from 'vitest';
import { server as msw } from '../../../../../test/msw.setup.ts';
import type { ApiDeps } from '../../../src/api/app.ts';
import { createApp } from '../../../src/api/create-app.ts';
import { certsUrlOf, createJwksCache, issuerOf } from '../../../src/api/middleware/access-jwt.ts';
import type { AppKeys } from '../../../src/auth/keys.ts';
import { SESSION_COOKIE, startSession } from '../../../src/auth/session.ts';
import { memoryLogger } from '../../../src/lib/log.ts';
import { makeTestKeys } from '../../auth/test-keys.ts';
import { openPassportDb, type PassportDb } from '../../passport/fixtures.ts';
import { memberWithReview } from '../../reviews/fixtures.ts';

// The fixture of P3c WP1.6's tests: createApp as the api serves it, on the admin host and the public host, behind
// a real Access JWT (msw serves the certs) and a real admin-host session; plus rows for the moderation routes.
// Rows no login may write freely are the owner's (mjk_migrator), as in the other P3 fixtures.

export const ADMIN_HOST = 'admin.mjk.test';
export const PUBLIC_HOST = 'mjk.test';
const TEAM = 'test-team';
const AUD = 'a'.repeat(64);
const nowS = () => Math.floor(Date.now() / 1000);

const pair = (await webcrypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true,
  ['sign', 'verify'],
)) as webcrypto.CryptoKeyPair;
const publicJwk = { ...(await webcrypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'kid-1' };
const privateJwk = { ...(await webcrypto.subtle.exportKey('jwk', pair.privateKey)), kid: 'kid-1' };

/** Serves the Access certs to every test of the file (CI never calls Cloudflare). Call once at the top level. */
export function useAccessCerts(): void {
  beforeEach(() => {
    msw.use(http.get(certsUrlOf(TEAM), () => HttpResponse.json({ keys: [publicJwk] })));
  });
}

export const accessJwt = (email: string): Promise<string> =>
  sign({ aud: [AUD], email, exp: nowS() + 600, iat: nowS(), nbf: nowS(), iss: issuerOf(TEAM), sub: 's' }, privateJwk);

export type Role = 'user' | 'moderator' | 'admin';
export type Reply = { status: number; body: unknown; headers: Headers };
export type Caller = (method: string, path: string, body?: unknown, over?: { query?: string }) => Promise<Reply>;
export type Staff = { id: string; email: string; handle: string; role: Role; call: Caller };

export type AdminApi = Awaited<ReturnType<typeof openAdminApi>>;

/**
 * `quarantineDir`: where the preview route reads pending variants (P3c PR 2), a scratch directory in tests;
 * `guardDir`: where the status panel reads `backup`, `drill` and `disk` (P3c K5), likewise.
 */
export async function openAdminApi(o: { quarantineDir?: string; guardDir?: string } = {}) {
  const p: PassportDb = await openPassportDb();
  const { logger } = memoryLogger('api');
  const deps: ApiDeps = {
    ...(o.quarantineDir === undefined ? {} : { quarantineDir: o.quarantineDir }),
    ...(o.guardDir === undefined ? {} : { guardDir: o.guardDir }),
    db: p.db,
    logger,
    ping: async () => true,
    keys: makeTestKeys(),
    site: { domain: PUBLIC_HOST, adminHost: ADMIN_HOST },
    clientAddress: { peer: () => '192.0.2.10' },
    access: {
      adminHost: ADMIN_HOST,
      issuer: issuerOf(TEAM),
      audience: AUD,
      keys: createJwksCache({ url: certsUrlOf(TEAM), logger }),
    },
  };
  const app = createApp(deps);

  /** One request. `host` and the cookie and JWT are chosen by the caller; JSON bodies carry their length. */
  async function request(
    method: string,
    path: string,
    o: { host?: string; jwt?: string; cookie?: string; body?: unknown } = {},
  ): Promise<Reply> {
    const body = o.body === undefined ? undefined : JSON.stringify(o.body);
    const host = o.host ?? ADMIN_HOST;
    const r = await app.request(`http://${host}${path}`, {
      method,
      headers: {
        host,
        'sec-fetch-site': 'same-origin',
        ...(o.jwt === undefined ? {} : { 'cf-access-jwt-assertion': o.jwt }),
        ...(o.cookie === undefined ? {} : { cookie: `${SESSION_COOKIE}=${o.cookie}` }),
        ...(body === undefined
          ? {}
          : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }),
      },
      ...(body === undefined ? {} : { body }),
    });
    const text = await r.text();
    // JSON answers are parsed; a binary one (a photo preview) is left out of `body`.
    const json = (r.headers.get('content-type') ?? '').startsWith('application/json');
    return { status: r.status, body: text === '' || !json ? null : JSON.parse(text), headers: r.headers };
  }

  /** A signed-in user of `role` on the admin host: a session and the matching Access JWT. */
  async function staff(role: Role, opts: { status?: string } = {}): Promise<Staff> {
    const u = await p.newUser({ role, ...(opts.status === undefined ? {} : { status: opts.status }) });
    const cookie = (await startSession(p.db, { userId: u.id, host: 'admin', method: 'code', sentToken: null })).token;
    const jwt = await accessJwt(u.email);
    return {
      ...u,
      role,
      call: (method, path, body, over) =>
        request(method, over?.query === undefined ? path : `${path}?${over.query}`, { jwt, cookie, body }),
    };
  }

  let seq = 0;
  /** A notice row (a notice, or an appeal when `category` is 'appeal'), as the owner would have it after the intake. */
  async function notice(o: {
    target_kind?: string;
    target_id: string;
    category?: string;
    anonymous?: boolean;
    receivedAgoS?: number;
    decision?: string | null;
    explanation?: string;
  }): Promise<string> {
    seq += 1;
    const category = o.category ?? 'terms';
    const named = category === 'appeal' ? false : category === 'csam' ? o.anonymous !== true : true;
    const r = await p.owner.query<{ id: string }>(
      `INSERT INTO notice (target_kind, target_id, category, explanation, notifier_name, notifier_email, good_faith,
         locale, received_at, decision, decided_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'nl', now() - make_interval(secs => $8), $9::text, CASE WHEN $9::text IS NULL THEN NULL ELSE now() END)
       RETURNING id`,
      [
        o.target_kind ?? 'review',
        o.target_id,
        category,
        o.explanation ?? `Uitleg ${seq}`,
        named ? 'A. Melder' : null,
        named ? `melder${seq}.${process.pid}@example.org` : null,
        category === 'appeal' ? null : true,
        o.receivedAgoS ?? 0,
        o.decision ?? null,
      ],
    );
    return (r.rows[0] as { id: string }).id;
  }

  /** A museum, a member and a review of it. */
  async function review(body: string | null = 'Een mooi museum.') {
    const museum = await p.visible(5);
    return { museumId: museum.id, ...(await memberWithReview(p, museum.id, { body })) };
  }

  /** A photo row of `userId` in `state`, as the pipeline leaves it. */
  async function photo(userId: string, museumId: string, reviewId: string | null, state = 'pending_review') {
    const r = await p.owner.query<{ id: string }>(
      `INSERT INTO media (user_id, museum_id, review_id, type, state, declared_size, chunk_count, sha256, width, height,
         public_key, consents_at)
       VALUES ($1, $2, $3, 'image/jpeg', $4, 1000, 1, sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 1200, 900, replace(gen_random_uuid()::text, '-', ''), now())
       RETURNING id`,
      [userId, museumId, reviewId, state],
    );
    return (r.rows[0] as { id: string }).id;
  }

  const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> =>
    (await p.owner.query(sql, params)).rows as T[];
  const count = async (sql: string, params: unknown[] = []): Promise<number> =>
    Number(((await rows<{ n: string }>(sql, params))[0] as { n: string }).n);

  return {
    p,
    app,
    keys: deps.keys as AppKeys,
    request,
    staff,
    notice,
    review,
    photo,
    rows,
    count,
    close: () => p.close(),
  };
}
