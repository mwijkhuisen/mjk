import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AuthDb, openAuthDb } from '../auth/fixtures.ts';

// P3c PR 2 (db/migrations/20261202000001_moderation_queue.sql): the posting row, the new column grants and the
// round trip of the migration. The logins are the real ones; fixtures are the superuser's.

const DENIED = '42501';
const CHECK = '23514';
const UNIQUE = '23505';
const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] as const;
const LOGINS = ['mjk_api', 'mjk_worker', 'mjk_ssr', 'mjk_backup'] as const;
const exec = promisify(execFile);

let a: AuthDb;
const pools = {} as Record<(typeof LOGINS)[number], pg.Pool>;
beforeAll(async () => {
  a = await openAuthDb();
  for (const l of LOGINS) pools[l] = new pg.Pool({ connectionString: a.tdb.urls[l], max: 2 });
}, 120_000);
afterAll(async () => {
  await Promise.all(Object.values(pools).map((p) => p.end()));
  await a.close();
});

const sorted = (xs: readonly string[]) => [...xs].sort();
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { code?: string }) => e.code ?? 'error',
  );
/** One statement as the superuser in a transaction that is always rolled back: 'ok' or its SQLSTATE. */
async function attempt(sql: string, params: unknown[] = []): Promise<string> {
  await a.admin.query('BEGIN');
  try {
    await a.admin.query(sql, params);
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code ?? 'error';
  } finally {
    await a.admin.query('ROLLBACK');
  }
}
const tablePrivs = async (login: string, rel: string) =>
  (
    await a.admin.query<{ priv: string; has: boolean }>(
      'SELECT x AS priv, has_table_privilege($1, $2, x) AS has FROM unnest($3::text[]) AS x',
      [login, `public.${rel}`, [...PRIVS]],
    )
  ).rows
    .filter((r) => r.has)
    .map((r) => r.priv);
/** The columns a login holds a privilege on, whether table-level (every column) or column-level. */
const colPrivs = async (login: string, table: string, privilege: 'SELECT' | 'INSERT' | 'UPDATE') =>
  (
    await a.admin.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.column_privileges
        WHERE table_schema = 'public' AND table_name = $1 AND grantee = $2 AND privilege_type = $3`,
      [table, login, privilege],
    )
  ).rows
    .map((r) => r.column_name)
    .sort();

describe('posting', () => {
  it('holds exactly one row, open, with nothing changed yet', async () => {
    const r = await a.admin.query('SELECT id, state, changed_at, changed_by FROM posting');
    expect(r.rows).toEqual([{ id: true, state: 'open', changed_at: null, changed_by: null }]);
  });

  it('cannot get a second row: the key is true and unique, false fails the CHECK', async () => {
    expect(await attempt('INSERT INTO posting DEFAULT VALUES')).toBe(UNIQUE);
    expect(await attempt('INSERT INTO posting (id) VALUES (true)')).toBe(UNIQUE);
    expect(await attempt('INSERT INTO posting (id) VALUES (false)')).toBe(CHECK);
    expect(await attempt('INSERT INTO posting (id) VALUES (NULL)')).toBe('23502');
  });

  it('checks the state', async () => {
    expect(await attempt("UPDATE posting SET state = 'paused'")).toBe('ok');
    expect(await attempt("UPDATE posting SET state = 'closed'")).toBe(CHECK);
    expect(await attempt('UPDATE posting SET state = NULL')).toBe('23502');
  });

  it('keeps its actor as a foreign key that is set null when the account goes', async () => {
    expect(await attempt('UPDATE posting SET changed_by = gen_random_uuid()')).toBe('23503');
    const u = await a.newUser();
    await a.admin.query('BEGIN');
    try {
      await a.admin.query('UPDATE posting SET changed_by = $1', [u.id]);
      await a.admin.query('DELETE FROM app_user WHERE id = $1', [u.id]);
      expect((await a.admin.query('SELECT changed_by FROM posting')).rows[0]).toEqual({ changed_by: null });
    } finally {
      await a.admin.query('ROLLBACK');
    }
  });

  it('is read by mjk_api only, which may UPDATE state, changed_at and changed_by and nothing else', async () => {
    expect(await tablePrivs('mjk_api', 'posting')).toEqual(['SELECT']);
    expect(await colPrivs('mjk_api', 'posting', 'UPDATE')).toEqual(sorted(['state', 'changed_at', 'changed_by']));
    expect(await colPrivs('mjk_api', 'posting', 'INSERT')).toEqual([]);
    for (const login of ['mjk_worker', 'mjk_ssr'] as const) {
      expect(await tablePrivs(login, 'posting'), login).toEqual([]);
      // P3d: the export reads when and by whom posting was last changed (worker SELECT on two columns)
      for (const priv of ['SELECT', 'INSERT', 'UPDATE'] as const)
        expect(await colPrivs(login, 'posting', priv), `${login} ${priv}`).toEqual(
          login === 'mjk_worker' && priv === 'SELECT' ? sorted(['changed_at', 'changed_by']) : [],
        );
    }
    expect(await tablePrivs('mjk_backup', 'posting')).toEqual(['SELECT']); // pg_read_all_data
    expect(await colPrivs('mjk_backup', 'posting', 'UPDATE')).toEqual([]);
  });

  it('through real statements: the api pauses and reopens, and no login inserts or deletes the row', async () => {
    const u = await a.newUser();
    await pools.mjk_api.query("UPDATE posting SET state = 'paused', changed_at = now(), changed_by = $1", [u.id]);
    expect((await a.admin.query('SELECT state, changed_by FROM posting')).rows[0]).toEqual({
      state: 'paused',
      changed_by: u.id,
    });
    await pools.mjk_api.query("UPDATE posting SET state = 'open'");
    await a.admin.query('UPDATE posting SET changed_at = NULL, changed_by = NULL');
    for (const login of LOGINS) {
      const p = pools[login];
      expect(await code(p.query('INSERT INTO posting DEFAULT VALUES')), `${login} INSERT`).toBe(DENIED);
      expect(await code(p.query('DELETE FROM posting')), `${login} DELETE`).toBe(DENIED);
      expect(await code(p.query('TRUNCATE posting')), `${login} TRUNCATE`).toBe(DENIED);
    }
    expect(await code(pools.mjk_api.query('UPDATE posting SET id = id'))).toBe(DENIED);
    expect(await code(pools.mjk_worker.query("UPDATE posting SET state = 'paused'"))).toBe(DENIED);
    expect(await code(pools.mjk_ssr.query("UPDATE posting SET state = 'paused'"))).toBe(DENIED);
    expect(await code(pools.mjk_ssr.query('SELECT state FROM posting'))).toBe(DENIED);
    expect(await code(pools.mjk_worker.query('SELECT state FROM posting'))).toBe(DENIED);
    expect((await a.admin.query('SELECT count(*)::int AS n FROM posting')).rows[0]).toEqual({ n: 1 });
  });
});

describe('the other new column grants', () => {
  it('mjk_api: app_user.trust_hold_at, media.decided_by and invite.expires_at; mjk_worker and mjk_ssr gain nothing', async () => {
    expect(await colPrivs('mjk_api', 'app_user', 'UPDATE')).toContain('trust_hold_at');
    expect(await colPrivs('mjk_api', 'media', 'UPDATE')).toContain('decided_by');
    expect(await colPrivs('mjk_api', 'invite', 'UPDATE')).toContain('expires_at');
    for (const [table, col] of [
      ['app_user', 'trust_hold_at'],
      ['media', 'decided_by'],
      ['invite', 'expires_at'],
    ] as const) {
      expect(await colPrivs('mjk_worker', table, 'UPDATE'), `worker ${table}`).not.toContain(col);
      expect(await colPrivs('mjk_ssr', table, 'UPDATE'), `ssr ${table}`).toEqual([]);
      expect(await colPrivs('mjk_ssr', table, 'SELECT'), `ssr ${table}`).toEqual([]);
    }
    // The worker may still read invite.expires_at (P2a's purge). P3d: the export reads trust_hold_at.
    expect(await colPrivs('mjk_worker', 'app_user', 'SELECT')).toContain('trust_hold_at');
    expect(await colPrivs('mjk_worker', 'app_user', 'UPDATE')).toEqual([]);
    expect(await colPrivs('mjk_worker', 'media', 'UPDATE')).not.toContain('decided_by');
  });

  it('mjk_api really can set them, and mjk_worker and mjk_ssr cannot', async () => {
    const u = await a.newUser();
    await pools.mjk_api.query('UPDATE app_user SET trust_hold_at = now() WHERE id = $1', [u.id]);
    await pools.mjk_api.query('UPDATE app_user SET trust_hold_at = NULL WHERE id = $1', [u.id]);
    await pools.mjk_api.query('UPDATE invite SET expires_at = now() WHERE false');
    await pools.mjk_api.query('UPDATE media SET decided_by = NULL WHERE false');
    for (const login of ['mjk_worker', 'mjk_ssr'] as const) {
      for (const sql of [
        'UPDATE app_user SET trust_hold_at = now() WHERE false',
        'UPDATE media SET decided_by = NULL WHERE false',
        'UPDATE invite SET expires_at = now() WHERE false',
      ])
        expect(await code(pools[login].query(sql)), `${login}: ${sql}`).toBe(DENIED);
    }
    // Still not granted to the api: the other columns the design keeps out of reach.
    for (const sql of [
      'UPDATE media SET decided_at = now() WHERE false',
      'UPDATE media SET user_id = user_id WHERE false',
      'UPDATE invite SET max_uses = max_uses WHERE false',
      'UPDATE invite SET code_hmac = code_hmac WHERE false',
      'UPDATE app_user SET handle = handle WHERE false',
    ])
      expect(await code(pools.mjk_api.query(sql)), sql).toBe(DENIED);
  });
});

describe('promote_trusted_members(uuid) as an object', () => {
  it('is owned by the migrator, a definer function with a pinned search_path', async () => {
    const r = await a.admin.query<{ prosecdef: boolean; proconfig: string[]; owner: string; ret: string }>(
      `SELECT prosecdef, proconfig, pg_get_userbyid(proowner) AS owner, prorettype::regtype::text AS ret
         FROM pg_proc WHERE oid = 'public.promote_trusted_members(uuid)'::regprocedure`,
    );
    expect(r.rows[0]).toEqual({
      prosecdef: true,
      proconfig: ['search_path=pg_catalog, pg_temp', 'TimeZone=UTC'],
      owner: 'mjk_migrator',
      ret: 'integer',
    });
  });
});

// The down section reverses exactly the up section: up, down, up again, and the schema is what it was.
describe('the migration round trip', () => {
  const MIGRATIONS = fileURLToPath(new URL('../../../../db/migrations', import.meta.url));
  const run = (cmd: string) =>
    exec('dbmate', ['--no-dump-schema', '--migrations-dir', MIGRATIONS, cmd], {
      env: { PATH: process.env.PATH, DATABASE_URL: a.tdb.urls.mjk_migrator },
    });
  const shape = async () =>
    (
      await a.admin.query<{ s: string }>(
        `SELECT concat_ws(' | ', 'cols', (SELECT string_agg(table_name || '.' || column_name, ',' ORDER BY table_name, column_name)
                                           FROM information_schema.columns WHERE table_schema = 'public'),
                'colgrants', (SELECT string_agg(table_name || '.' || column_name || ':' || grantee || ':' || privilege_type, ','
                                                 ORDER BY table_name, column_name, grantee, privilege_type)
                                FROM information_schema.column_privileges
                               WHERE table_schema = 'public' AND grantee LIKE 'mjk\\_%'),
                'procs', (SELECT string_agg(proname, ',' ORDER BY proname) FROM pg_proc WHERE pronamespace = 'public'::regnamespace))
         AS s`,
      )
    ).rows[0]?.s as string;

  it('down removes posting, trust_hold_at, the function and the three grants; up restores them', {
    timeout: 60_000,
  }, async () => {
    const before = await shape();
    expect(before).toContain('posting.state');
    expect(before).toContain('promote_trusted_members');
    // Roll back every later migration first, then this one, so a newer migration never turns this into its test.
    const newest = async () =>
      (await a.admin.query<{ v: string }>('SELECT max(version) AS v FROM schema_migrations')).rows[0]?.v as string;
    while ((await newest()) > '20261202000001') await run('rollback');
    await run('rollback');
    const down = await shape();
    expect(down).not.toContain('posting.');
    expect(down).not.toContain('trust_hold_at');
    expect(down).not.toContain('promote_trusted_members');
    expect(down).not.toContain('invite.expires_at:mjk_api:UPDATE');
    expect(down).not.toContain('media.decided_by:mjk_api:UPDATE');
    expect((await a.admin.query("SELECT to_regclass('public.posting') AS t")).rows[0]).toEqual({ t: null });
    await run('migrate');
    expect(await shape()).toBe(before);
    expect((await a.admin.query('SELECT state FROM posting')).rows).toEqual([{ state: 'open' }]);
  });
});
