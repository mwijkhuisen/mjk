import pg from 'pg';
import { applyRoles } from '../scripts/dev-db.ts';
import { type DbLogin, LOGINS } from '../src/db/migrate.ts';
import { run } from '../src/main.ts';

// Integration-test helper. Needs DATABASE_URL: a superuser of a throw-away
// PostgreSQL 18 cluster (CI's service container). Creates a database of its own
// with the five logins applied; migrations are the caller's job.

let counter = 0;

export type TestDb = {
  /** Superuser URL of the new database, plus one URL per login. */
  urls: Record<DbLogin | 'admin', string>;
  drop: () => Promise<void>;
};

/**
 * Drops database `name` through `c` (a superuser connected to another database). pg-pool's end() resolves before
 * each client's socket has closed: a forced drop would then terminate a backend whose client is still ending (an
 * uncaught 57P01 that fails the whole run). Waits up to 5 s for the database to empty first.
 */
export async function dropWhenIdle(c: pg.Client, name: string): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    const { rows } = await c.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1',
      [name],
    );
    if (rows[0]?.n === 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}

export async function createTestDb(): Promise<TestDb> {
  const server = process.env.DATABASE_URL ?? '';
  const admin = new URL(server);
  const name = `mjk_it_${process.pid}_${counter++}`;
  const maintenance = new pg.Client({ connectionString: server });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE ${name}`);
  } finally {
    await maintenance.end();
  }
  const drop = async () => {
    const c = new pg.Client({ connectionString: server });
    await c.connect();
    try {
      await dropWhenIdle(c, name);
    } finally {
      await c.end();
    }
  };
  try {
    admin.pathname = `/${name}`;
    const client = new pg.Client({ connectionString: admin.href });
    await client.connect();
    let passwords: Record<DbLogin, string>;
    try {
      passwords = await applyRoles(client);
    } finally {
      await client.end();
    }
    const urls = { admin: admin.href } as TestDb['urls'];
    for (const login of LOGINS) {
      const u = new URL(admin.href);
      u.username = login;
      u.password = passwords[login];
      urls[login] = u.href;
    }
    return { urls, drop };
  } catch (err) {
    await drop();
    throw err;
  }
}

/** createTestDb() plus every migration, applied by the real `migrate` role as mjk_migrator. */
export async function createMigratedDb(): Promise<TestDb> {
  const db = await createTestDb();
  try {
    const log: string[] = [];
    const code = await run(['migrate'], { PATH: process.env.PATH, DATABASE_URL: db.urls.mjk_migrator }, (l) =>
      log.push(l),
    );
    if (code !== 0) throw new Error(`migrate exited ${code}: ${log.join(' | ')}`);
    return db;
  } catch (err) {
    await db.drop();
    throw err;
  }
}
