import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedDb, type TestDb } from '../db.ts';

// P3c WP1.1 (db/migrations/20261201000001_moderation.sql): public.audit_log_purge(), the one way a row of
// audit_log goes. Rows are the migrator's (it owns the table); the caller is mjk_worker.

let db: TestDb;
let owner: pg.Client;
let worker: pg.Client;
beforeAll(async () => {
  db = await createMigratedDb();
  owner = new pg.Client({ connectionString: db.urls.mjk_migrator });
  worker = new pg.Client({ connectionString: db.urls.mjk_worker });
  await owner.connect();
  await worker.connect();
}, 120_000);
afterAll(async () => {
  await worker.end();
  await owner.end();
  await db.drop();
});

const OLD = "now() - interval '3 years' - interval '1 day'";
const YOUNG = "now() - interval '3 years' + interval '1 day'";
async function seed(): Promise<void> {
  await owner.query('DELETE FROM audit_log');
  for (const [at, action] of [
    [OLD, 'seed.old'],
    [YOUNG, 'seed.young'],
    ['now()', 'seed.new'],
  ] as const)
    await owner.query(`INSERT INTO audit_log (at, actor_kind, action) VALUES (${at}, 'system', '${action}')`);
}
const actions = async () =>
  (await owner.query<{ action: string }>('SELECT action FROM audit_log ORDER BY at')).rows.map((r) => r.action);

describe('audit_log_purge()', () => {
  it('deletes the rows older than three years and counts them', async () => {
    await seed();
    const r = await worker.query<{ n: string }>('SELECT public.audit_log_purge() AS n');
    expect(r.rows[0]?.n).toBe('1'); // bigint
    expect(await actions()).toEqual(['seed.young', 'seed.new']);
    // Nothing more to do the second time.
    expect((await worker.query<{ n: string }>('SELECT public.audit_log_purge() AS n')).rows[0]?.n).toBe('0');
    expect(await actions()).toEqual(['seed.young', 'seed.new']);
  });

  it('does the same whatever the caller sets: another time zone', async () => {
    await seed();
    await worker.query("SET TimeZone = 'Pacific/Kiritimati'");
    try {
      expect((await worker.query<{ n: string }>('SELECT public.audit_log_purge() AS n')).rows[0]?.n).toBe('1');
      expect(await actions()).toEqual(['seed.young', 'seed.new']);
    } finally {
      await worker.query('RESET TimeZone');
    }
  });

  it('does the same whatever the caller sets: a search_path with its own audit_log first', async () => {
    await seed();
    // The worker may or may not be allowed a temp table; either way the function must read public.audit_log.
    let temp = false;
    try {
      await worker.query('CREATE TEMP TABLE audit_log (at timestamptz, action text)');
      await worker.query("INSERT INTO audit_log VALUES (now() - interval '10 years', 'temp.old')");
      temp = true;
    } catch (e) {
      expect((e as { code?: string }).code).toBe('42501');
    }
    await worker.query('SET search_path = pg_temp, public');
    try {
      expect((await worker.query<{ n: string }>('SELECT public.audit_log_purge() AS n')).rows[0]?.n).toBe('1');
      expect(await actions()).toEqual(['seed.young', 'seed.new']);
      if (temp) {
        const rows = await worker.query('SELECT action FROM pg_temp.audit_log');
        expect(rows.rows).toEqual([{ action: 'temp.old' }]);
      }
    } finally {
      await worker.query('RESET search_path');
      if (temp) await worker.query('DROP TABLE pg_temp.audit_log');
    }
  });

  it('is a definer function with a pinned search_path and time zone, no parameters, owned by the migrator', async () => {
    const r = await owner.query<{
      prosecdef: boolean;
      proconfig: string[];
      pronargs: number;
      owner: string;
      ret: string;
    }>(
      `SELECT prosecdef, proconfig, pronargs, pg_get_userbyid(proowner) AS owner, prorettype::regtype::text AS ret
         FROM pg_proc WHERE oid = 'public.audit_log_purge()'::regprocedure`,
    );
    const f = r.rows[0];
    expect(f?.prosecdef).toBe(true);
    expect(f?.pronargs).toBe(0);
    expect(f?.owner).toBe('mjk_migrator');
    expect(f?.ret).toBe('bigint');
    expect(f?.proconfig).toContain('search_path=pg_catalog, pg_temp');
    expect(f?.proconfig).toContain('TimeZone=UTC');
  });

  it('only mjk_worker may execute it', async () => {
    const acl = await owner.query<{ grantee: string }>(
      `SELECT coalesce(NULLIF(grantee::regrole::text, '-'), 'PUBLIC') AS grantee
         FROM aclexplode((SELECT proacl FROM pg_proc WHERE oid = 'public.audit_log_purge()'::regprocedure))
        WHERE privilege_type = 'EXECUTE'`,
    );
    expect(acl.rows.map((r) => r.grantee).sort()).toEqual(['mjk_migrator', 'mjk_worker']);
    for (const login of ['mjk_api', 'mjk_ssr', 'mjk_backup']) {
      const c = new pg.Client({ connectionString: db.urls[login as 'mjk_api'] });
      await c.connect();
      try {
        await expect(c.query('SELECT public.audit_log_purge()'), login).rejects.toMatchObject({ code: '42501' });
      } finally {
        await c.end();
      }
    }
  });
});
