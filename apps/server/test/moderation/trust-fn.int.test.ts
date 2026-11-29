import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promoteTrusted, setTrust } from '../../src/moderation/trust.ts';
import { type AuthDb, openAuthDb } from '../auth/fixtures.ts';

// P3c PR 2 (db/migrations/20261202000001_moderation_queue.sql): public.promote_trusted_members(uuid), the trust
// rule, run by the worker, and setTrust (the api's). The conditions: active, not trusted, no hold, 14 days old,
// 3 approved photos. Fixtures are the superuser's.

let a: AuthDb;
let museumId: string;
beforeAll(async () => {
  a = await openAuthDb();
  museumId = (
    await a.admin.query<{ id: string }>(
      "INSERT INTO museum (slug, name) VALUES ('trust-museum', 'Museum') RETURNING id",
    )
  ).rows[0]?.id as string;
}, 120_000);
afterAll(() => a.close());

type Opts = { age?: string; photos?: Record<string, number>; status?: string; trusted?: boolean; hold?: boolean };
/** A member with `photos` (state -> count), `age` old (an interval), and the flags. */
async function member(o: Opts = {}) {
  const u = await a.newUser(o.status === undefined ? {} : { status: o.status });
  await a.admin.query(
    `UPDATE app_user SET created_at = now() - $2::interval,
       trusted_at = CASE WHEN $3 THEN now() - interval '1 day' END,
       trust_hold_at = CASE WHEN $4 THEN now() - interval '1 day' END
     WHERE id = $1`,
    [u.id, o.age ?? '30 days', o.trusted ?? false, o.hold ?? false],
  );
  for (const [state, n] of Object.entries(o.photos ?? { approved: 3 }))
    for (let i = 0; i < n; i++) await photo(u.id, state);
  return u.id;
}
async function photo(userId: string, state: string) {
  const needsPublished = ['pending_review', 'approved', 'removed'].includes(state);
  await a.admin.query(
    `INSERT INTO media (user_id, museum_id, type, state, declared_size, chunk_count, sha256, width, height, public_key,
       consents_at)
     VALUES ($1, $2, 'image/jpeg', $3, 1000, 1, $4, $5, $5, $6, now())`,
    [
      userId,
      museumId,
      state,
      randomBytes(32),
      needsPublished ? 100 : null,
      needsPublished ? randomBytes(16).toString('hex') : null,
    ],
  );
}
const trusted = async (id: string) =>
  (await a.admin.query<{ t: Date | null }>('SELECT trusted_at AS t FROM app_user WHERE id = $1', [id])).rows[0]?.t !==
  null;
const audit = async (id: string) =>
  (
    await a.admin.query(
      'SELECT actor_id, actor_kind, action, target_kind, detail FROM audit_log WHERE target_id = $1 ORDER BY id',
      [id],
    )
  ).rows;
const ONE_ROW = [
  { actor_id: null, actor_kind: 'system', action: 'user.trust', target_kind: 'user', detail: { automatic: true } },
];

describe('promote_trusted_members()', () => {
  it('promotes a member who meets every condition, with one audit row of the system', async () => {
    const id = await member();
    expect(await promoteTrusted(a.worker, id)).toBe(1);
    expect(await trusted(id)).toBe(true);
    expect(await audit(id)).toEqual(ONE_ROW);
    // Already trusted now: a second run changes nothing and writes nothing.
    expect(await promoteTrusted(a.worker, id)).toBe(0);
    expect(await audit(id)).toHaveLength(1);
  });

  it('sets trusted_at from the database clock', async () => {
    const id = await member({ photos: { approved: 4 } });
    const before = Date.now();
    await promoteTrusted(a.worker, id);
    const at = (await a.admin.query<{ t: Date }>('SELECT trusted_at AS t FROM app_user WHERE id = $1', [id])).rows[0]
      ?.t as Date;
    expect(Math.abs(at.getTime() - before)).toBeLessThan(60_000);
  });

  it('promotes at exactly 14 days and 3 photos, not a moment earlier', async () => {
    const edge = await member({ age: '14 days', photos: { approved: 3 } });
    const young = await member({ age: '13 days 23 hours', photos: { approved: 3 } });
    expect(await promoteTrusted(a.worker, edge)).toBe(1);
    expect(await promoteTrusted(a.worker, young)).toBe(0);
  });

  const failing: [string, Opts][] = [
    ['2 approved photos', { photos: { approved: 2 } }],
    ['no photos', { photos: {} }],
    ['an account 13 days old', { age: '13 days' }],
    ['a hold set', { hold: true }],
    ['a ban', { status: 'banned' }],
    ['a deleted account', { status: 'deleted' }],
    ['photos pending_review (not counted)', { photos: { approved: 2, pending_review: 5 } }],
    ['photos removed (not counted)', { photos: { approved: 2, removed: 5 } }],
    [
      'photos rejected, failed and processing (not counted)',
      { photos: { approved: 2, rejected: 2, failed: 2, processing: 2 } },
    ],
  ];
  for (const [name, o] of failing)
    it(`does not promote a member with ${name}`, async () => {
      const id = await member(o);
      expect(await promoteTrusted(a.worker, id)).toBe(0);
      expect(await trusted(id)).toBe(false);
      expect(await audit(id)).toEqual([]);
    });

  it('does not touch a member who is already trusted: trusted_at stays, no audit row', async () => {
    const id = await member({ trusted: true });
    const before = (await a.admin.query('SELECT trusted_at FROM app_user WHERE id = $1', [id])).rows[0];
    expect(await promoteTrusted(a.worker, id)).toBe(0);
    expect((await a.admin.query('SELECT trusted_at FROM app_user WHERE id = $1', [id])).rows[0]).toEqual(before);
    expect(await audit(id)).toEqual([]);
  });

  it('with a member as p_user promotes that member only, with null every member who qualifies; the count is exact', async () => {
    await promoteTrusted(a.worker, null); // clear whoever the earlier tests left qualifying
    const [one, two, three] = [await member(), await member(), await member()];
    const none = await member({ hold: true });
    expect(await promoteTrusted(a.worker, one)).toBe(1);
    expect(await trusted(one)).toBe(true);
    expect(await trusted(two)).toBe(false);
    expect(await trusted(three)).toBe(false);
    expect(await promoteTrusted(a.worker, null)).toBe(2);
    expect(await trusted(two)).toBe(true);
    expect(await trusted(three)).toBe(true);
    expect(await trusted(none)).toBe(false);
    for (const id of [one, two, three]) expect(await audit(id), id).toEqual(ONE_ROW);
    expect(await promoteTrusted(a.worker, null)).toBe(0);
  });

  it('an unknown member promotes nobody', async () => {
    expect(await promoteTrusted(a.worker, crypto.randomUUID())).toBe(0);
  });

  it('a hold that setTrust sets keeps the rule from promoting again, and trust by hand lifts it', async () => {
    const id = await member({ trusted: true });
    expect(await setTrust(a.db, id, false)).toBe(true);
    expect(await trusted(id)).toBe(false);
    expect(await promoteTrusted(a.worker, id)).toBe(0);
    expect(await setTrust(a.db, id, true)).toBe(true);
    expect(await trusted(id)).toBe(true);
    expect((await a.admin.query('SELECT trust_hold_at FROM app_user WHERE id = $1', [id])).rows[0]).toEqual({
      trust_hold_at: null,
    });
  });

  it('is a definer function with a pinned search_path and time zone, owned by the migrator', async () => {
    const r = await a.admin.query<{ prosecdef: boolean; proconfig: string[]; pronargs: number; owner: string }>(
      `SELECT prosecdef, proconfig, pronargs, pg_get_userbyid(proowner) AS owner
         FROM pg_proc WHERE oid = 'public.promote_trusted_members(uuid)'::regprocedure`,
    );
    expect(r.rows[0]).toEqual({
      prosecdef: true,
      proconfig: ['search_path=pg_catalog, pg_temp', 'TimeZone=UTC'],
      pronargs: 1,
      owner: 'mjk_migrator',
    });
  });

  it('only mjk_worker may execute it', async () => {
    const acl = await a.admin.query<{ grantee: string }>(
      `SELECT coalesce(NULLIF(grantee::regrole::text, '-'), 'PUBLIC') AS grantee
         FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = 'public.promote_trusted_members(uuid)'::regprocedure))
        WHERE privilege_type = 'EXECUTE'`,
    );
    expect(acl.rows.map((r) => r.grantee).sort()).toEqual(['mjk_migrator', 'mjk_worker']);
    for (const login of ['mjk_api', 'mjk_ssr', 'mjk_backup'] as const) {
      const c = new pg.Client({ connectionString: a.tdb.urls[login] });
      await c.connect();
      try {
        await expect(c.query('SELECT public.promote_trusted_members(NULL)'), login).rejects.toMatchObject({
          code: '42501',
        });
      } finally {
        await c.end();
      }
    }
  });
});

describe('setTrust()', () => {
  it('sets trusted_at and clears the hold; revoking clears trusted_at and sets the hold', async () => {
    const id = await member({ hold: true });
    expect(await setTrust(a.db, id, true)).toBe(true);
    expect(
      (await a.admin.query('SELECT trusted_at IS NOT NULL AS t, trust_hold_at AS h FROM app_user WHERE id = $1', [id]))
        .rows[0],
    ).toEqual({ t: true, h: null });
    expect(await setTrust(a.db, id, false)).toBe(true);
    expect(
      (await a.admin.query('SELECT trusted_at AS t, trust_hold_at IS NOT NULL AS h FROM app_user WHERE id = $1', [id]))
        .rows[0],
    ).toEqual({ t: null, h: true });
  });

  it('writes no audit row, and returns false for an unknown or deleted member', async () => {
    const id = await member();
    await setTrust(a.db, id, true);
    expect(await audit(id)).toEqual([]);
    expect(await setTrust(a.db, crypto.randomUUID(), true)).toBe(false);
    const gone = await member({ status: 'deleted' });
    expect(await setTrust(a.db, gone, true)).toBe(false);
    expect(await trusted(gone)).toBe(false);
  });

  it('works on a banned member (trust is cleared there by the ban, not refused here)', async () => {
    const id = await member({ status: 'banned', trusted: true });
    expect(await setTrust(a.db, id, false)).toBe(true);
    expect(await trusted(id)).toBe(false);
  });

  it("runs inside the caller's transaction", async () => {
    const id = await member();
    await expect(
      a.db.transaction().execute(async (trx) => {
        expect(await setTrust(trx, id, true)).toBe(true);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await trusted(id)).toBe(false);
  });
});

describe('promoteTrusted() as a login without the grant', () => {
  it('fails for mjk_api with a permission error', async () => {
    await expect(promoteTrusted(a.db, null)).rejects.toMatchObject({ code: '42501' });
  });
});
