import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AuthDb, openAuthDb } from '../auth/fixtures.ts';

// P3c WP1.1 (db/migrations/20261201000001_moderation.sql): public.lift_expired_bans(), run by the worker.

let a: AuthDb;
let owner: pg.Client;
let worker: pg.Client;
beforeAll(async () => {
  a = await openAuthDb();
  owner = new pg.Client({ connectionString: a.tdb.urls.mjk_migrator });
  worker = new pg.Client({ connectionString: a.tdb.urls.mjk_worker });
  await owner.connect();
  await worker.connect();
}, 120_000);
afterAll(async () => {
  await worker.end();
  await owner.end();
  await a.close();
});

type U = { status: string; banned_until: Date | null; ban_reason: string | null };
const row = async (id: string): Promise<U> =>
  (await owner.query<U>('SELECT status, banned_until, ban_reason FROM app_user WHERE id = $1', [id])).rows[0] as U;
const banned = async (until: string | null, status = 'banned') => {
  const u = await a.newUser({ status });
  await owner.query(`UPDATE app_user SET banned_until = ${until ?? 'NULL'}, ban_reason = 'reden' WHERE id = $1`, [
    u.id,
  ]);
  return u.id;
};
const lift = async () =>
  Number((await worker.query<{ n: number }>('SELECT public.lift_expired_bans() AS n')).rows[0]?.n);
const audit = async (id: string) =>
  (
    await owner.query(
      'SELECT actor_id, actor_kind, action, target_kind, detail FROM audit_log WHERE target_id = $1 ORDER BY id',
      [id],
    )
  ).rows;

describe('lift_expired_bans()', () => {
  it('lifts an expired ban, clears it and writes one audit row each', async () => {
    const one = await banned("now() - interval '1 minute'");
    const two = await banned("now() - interval '30 days'");
    const n = await lift();
    expect(n).toBeGreaterThanOrEqual(2);
    for (const id of [one, two]) {
      expect(await row(id)).toEqual({ status: 'active', banned_until: null, ban_reason: null });
      expect(await audit(id)).toEqual([
        { actor_id: null, actor_kind: 'system', action: 'user.unban', target_kind: 'user', detail: { expired: true } },
      ]);
    }
    // A second run finds nothing and writes nothing.
    expect(await lift()).toBe(0);
    expect(await audit(one)).toHaveLength(1);
  });

  it('returns exactly the number lifted', async () => {
    await lift();
    const ids = [
      await banned("now() - interval '1 hour'"),
      await banned("now() - interval '2 hours'"),
      await banned("now() - interval '3 hours'"),
    ];
    expect(await lift()).toBe(3);
    for (const id of ids) expect((await row(id)).status).toBe('active');
  });

  it('leaves a ban that has not ended, a permanent ban and a member who is not banned', async () => {
    await lift();
    const future = await banned("now() + interval '1 day'");
    const permanent = await banned(null);
    const deleted = await banned("now() - interval '1 day'", 'deleted');
    const active = (await a.newUser()).id;
    await owner.query("UPDATE app_user SET banned_until = now() - interval '1 day' WHERE id = $1", [active]);
    expect(await lift()).toBe(0);
    expect((await row(future)).status).toBe('banned');
    expect((await row(future)).banned_until).not.toBeNull();
    expect(await row(permanent)).toMatchObject({ status: 'banned', banned_until: null, ban_reason: 'reden' });
    expect(await row(deleted)).toMatchObject({ status: 'deleted', ban_reason: 'reden' });
    expect((await row(deleted)).banned_until).not.toBeNull();
    expect((await row(active)).banned_until).not.toBeNull();
    for (const id of [future, permanent, deleted, active]) expect(await audit(id)).toEqual([]);
  });

  it('is a definer function with a pinned search_path, no parameters, owned by the migrator', async () => {
    const r = await owner.query<{
      prosecdef: boolean;
      proconfig: string[];
      pronargs: number;
      owner: string;
      ret: string;
    }>(
      `SELECT prosecdef, proconfig, pronargs, pg_get_userbyid(proowner) AS owner, prorettype::regtype::text AS ret
         FROM pg_proc WHERE oid = 'public.lift_expired_bans()'::regprocedure`,
    );
    const f = r.rows[0];
    expect(f?.prosecdef).toBe(true);
    expect(f?.pronargs).toBe(0);
    expect(f?.owner).toBe('mjk_migrator');
    expect(f?.ret).toBe('integer');
    expect(f?.proconfig).toEqual(['search_path=pg_catalog, pg_temp']);
  });

  it('only mjk_worker may execute it', async () => {
    const acl = await owner.query<{ grantee: string }>(
      `SELECT coalesce(NULLIF(grantee::regrole::text, '-'), 'PUBLIC') AS grantee
         FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = 'public.lift_expired_bans()'::regprocedure))
        WHERE privilege_type = 'EXECUTE'`,
    );
    expect(acl.rows.map((r) => r.grantee).sort()).toEqual(['mjk_migrator', 'mjk_worker']);
    for (const login of ['mjk_api', 'mjk_ssr', 'mjk_backup'] as const) {
      const c = new pg.Client({ connectionString: a.tdb.urls[login] });
      await c.connect();
      try {
        await expect(c.query('SELECT public.lift_expired_bans()'), login).rejects.toMatchObject({ code: '42501' });
      } finally {
        await c.end();
      }
    }
  });
});
