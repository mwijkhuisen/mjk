import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpResponse, http } from 'msw';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { server } from '../../../../test/msw.setup.ts';
import { createDb, type Db } from '../../src/db/kysely.ts';
import { createPool } from '../../src/db/pool.ts';
import { createPinger } from '../../src/lib/healthchecks.ts';
import { memoryLogger } from '../../src/lib/log.ts';
import { pingWorkerHealth } from '../../src/worker/health-ping.ts';
import { createMigratedDb, type TestDb } from '../db.ts';

// P3c K5 (PHASES criterion 14): the worker's health ping fails, and logs `mail_cap_near`, whenever this month's
// mails are at 80 % of MJK_MAIL_CAP, whether or not the museum sync is fresh.

const KEY = `${'k'.repeat(10)}_-${'k'.repeat(10)}`;
const ENV = { MJK_MAIL_CAP: '100' };
let testDb: TestDb;
let admin: pg.Client;
let pool: pg.Pool;
let db: Db;
let hits: string[];

const pinger = () => {
  const dir = mkdtempSync(join(tmpdir(), 'mjk-mcap-'));
  writeFileSync(join(dir, 'hc_ping_key'), `${KEY}\n`);
  return createPinger({ logger: memoryLogger().logger, secretsDir: dir });
};

const setSent = (count: number) =>
  admin.query(
    `INSERT INTO rate_limit (bucket, key, window_start, window_end, count)
     VALUES ('mail_sent', 'site',
       date_trunc('month', now() AT TIME ZONE 'Europe/Amsterdam') AT TIME ZONE 'Europe/Amsterdam',
       (date_trunc('month', now() AT TIME ZONE 'Europe/Amsterdam') + interval '1 month') AT TIME ZONE 'Europe/Amsterdam', $1)
     ON CONFLICT (bucket, key, window_start) DO UPDATE SET count = $1`,
    [count],
  );

const sync = (ago: string) =>
  admin.query(
    `INSERT INTO museum_sync_run (mode, started_at, finished_at, outcome)
     VALUES ('sync', now() - $1::interval - interval '1 minute', now() - $1::interval, 'applied')`,
    [ago],
  );

beforeAll(async () => {
  testDb = await createMigratedDb();
  admin = new pg.Client({ connectionString: testDb.urls.admin });
  await admin.connect();
  const p = createPool('mjk_worker', { DATABASE_URL: testDb.urls.mjk_worker }, { max: 2 });
  if (typeof p === 'string') throw new Error(p);
  pool = p;
  db = createDb(pool);
});
afterAll(async () => {
  await db?.destroy();
  await admin?.end();
  await testDb?.drop();
});
beforeEach(async () => {
  await admin.query('DELETE FROM museum_sync_run');
  await admin.query('DELETE FROM rate_limit');
  hits = [];
  server.use(
    http.post('https://hc-ping.com/:key/:slug', ({ params }) => {
      hits.push(`${params.slug}`);
      return new HttpResponse('OK');
    }),
    http.post('https://hc-ping.com/:key/:slug/fail', ({ params }) => {
      hits.push(`${params.slug}/fail`);
      return new HttpResponse('OK');
    }),
  );
});

describe('the mail budget and the worker ping', () => {
  it('79 %: no line, and success while the sync is fresh', async () => {
    await sync('1 day');
    await setSent(79);
    const { logger, lines } = memoryLogger('worker');
    await pingWorkerHealth(db, pinger(), logger, ENV);
    expect(hits).toEqual(['mjk-worker']);
    expect(lines()).toEqual([]);
  });

  it('80 %: mail_cap_near, and the ping fails', async () => {
    await sync('1 day');
    await setSent(80);
    const { logger, lines } = memoryLogger('worker');
    await pingWorkerHealth(db, pinger(), logger, ENV);
    expect(hits).toEqual(['mjk-worker/fail']);
    expect(lines().map((l) => l.msg)).toEqual(['mail_cap_near']);
  });

  it('80 % with a stale sync: both lines, and the ping fails', async () => {
    await sync('9 days');
    await setSent(80);
    const { logger, lines } = memoryLogger('worker');
    await pingWorkerHealth(db, pinger(), logger, ENV);
    expect(hits).toEqual(['mjk-worker/fail']);
    expect(lines().map((l) => l.msg)).toEqual(['sync_stale', 'mail_cap_near']);
  });
});
