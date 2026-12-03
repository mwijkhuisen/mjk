import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { http, passthrough } from 'msw';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { server } from '../../../../test/msw.setup.ts';
import { runAdmin } from '../../src/admin/cli.ts';
import { parseBackupConfig, resticEnv } from '../../src/backup/plan.ts';
import { runBackup } from '../../src/backup/run.ts';
import { createDb } from '../../src/db/kysely.ts';
import { PG_TYPES } from '../../src/db/pool.ts';
import { ACCOUNT_DELETE_JOB, accountDeleteJob, requestDeletion } from '../../src/lifecycle/deletion.ts';
import { mediaPublishJob } from '../../src/media/publish.ts';
import type { R2Client } from '../../src/media/r2.ts';
import { makeTestKeys } from '../auth/test-keys.ts';
import { dropWhenIdle } from '../db.ts';
import { dropBucket, listKeys, minioBucket, minioUrl, pendingPhoto } from '../media/pending.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';

// P3d criterion 7 (A§13.5, A§17.6): a restore of a snapshot taken before an account's deletion, after the deletion
// list is re-applied (`admin deletion replay`, then the worker's `account_delete` job), holds no row, original or
// variant of that account. The whole path runs for real: the backup role (pg_dump 18 in the PostgreSQL container,
// restic on the MinIO stand-in), `restic restore`, `pg_restore` into a NEW database of the same cluster (owners and
// grants come back with the dump, so mjk_api and mjk_worker log in to it; createTestDb is not called again, it
// resets the logins' passwords) and the replay. Skipped locally without MJK_TEST_MINIO_URL, a failure under CI.

const exec = promisify(execFile);
const container = process.env.PG_LOG_CONTAINER ?? '';
const resticBin = process.env.MJK_TEST_RESTIC ?? 'restic';
const signal = new AbortController().signal;
// Records kept on purpose after an erasure (A§13.5): the audit log, a notice the member filed, the handle reservation.
const KEPT = ['audit_log', 'handle_reservation', 'notice'];

const rnd = (bytes = 18) => randomBytes(bytes).toString('base64url');
const inPg = async (args: string[], user = 'root') =>
  (await exec('docker', ['exec', '-u', user, container, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout;

/** pg_dump 18 runs inside the PostgreSQL container (the runner's client is older); the dump is copied back. */
function pgDumpShim(dir: string): string {
  const path = join(dir, 'pg_dump');
  writeFileSync(
    path,
    `#!/bin/sh
cid=${container}
out=
n=$#
while [ "$n" -gt 0 ]; do
  a=$1; shift; n=$((n-1))
  case "$a" in --file=*) out=\${a#--file=} ;; *) set -- "$@" "$a" ;; esac
done
tmp=/tmp/mjk-shim-$$
docker exec -u root "$cid" mkdir -p "$tmp" || exit 1
sed 's/^127\\.0\\.0\\.1:[0-9]*:/127.0.0.1:5432:/' "$PGPASSFILE" > "$out.pgpass"
docker cp "$out.pgpass" "$cid:$tmp/pgpass" || exit 1
rm -f "$out.pgpass"
docker exec -u root "$cid" chmod 600 "$tmp/pgpass" || exit 1
docker exec -u root -e PGHOST -e PGUSER -e PGDATABASE -e PGAPPNAME -e PGCONNECT_TIMEOUT -e PGSSLMODE \\
  -e PGPORT=5432 -e "PGPASSFILE=$tmp/pgpass" "$cid" pg_dump "$@" "--file=$tmp/out.dump"
rc=$?
if [ $rc -eq 0 ]; then docker cp "$cid:$tmp/out.dump" "$out" || rc=1; fi
docker exec -u root "$cid" rm -rf "$tmp"
exit $rc
`,
  );
  chmodSync(path, 0o755);
  return path;
}

/** The public tables any row of which holds `text` (a scan through row_to_json). */
async function holding(client: pg.Client, text: string): Promise<string[]> {
  const tables = await client.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'");
  const found: string[] = [];
  for (const { t } of tables.rows) {
    const r = await client.query(
      `SELECT 1 FROM public.${JSON.stringify(t)} x WHERE strpos(row_to_json(x)::text, $1) > 0 LIMIT 1`,
      [text],
    );
    if (r.rowCount) found.push(t);
  }
  return found;
}

const rowCounts = async (client: pg.Client): Promise<Record<string, number>> => {
  const tables = await client.query<{ t: string }>(
    "SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
  );
  const out: Record<string, number> = {};
  for (const { t } of tables.rows) {
    const r = await client.query<{ n: string }>(`SELECT count(*) AS n FROM public.${JSON.stringify(t)}`);
    out[t] = Number(r.rows[0]?.n);
  }
  return out;
};

if (minioUrl === '') {
  if (process.env.CI) {
    it('MJK_TEST_MINIO_URL is set in CI', () => {
      expect.fail('MJK_TEST_MINIO_URL must name the MinIO stand-in in CI');
    });
  } else {
    it.skip('a restore re-applies the deletions (skipped: MJK_TEST_MINIO_URL is not set)', () => {});
  }
} else {
  describe('a restore, then the replay of the deletions since the snapshot', () => {
    const origin = new URL(minioUrl).origin;
    const accessKey = process.env.MJK_TEST_MINIO_ACCESS_KEY ?? '';
    const secretKey = process.env.MJK_TEST_MINIO_SECRET_KEY ?? '';
    const restoredName = `mjk_it_restored_${process.pid}`;
    const dirs: string[] = [];
    const keys = makeTestKeys();

    let p: PassportDb;
    let c: R2Client;
    let restoredAdmin: pg.Client;
    let restoredWorker: ReturnType<typeof createDb>;
    let restoredOriginals: string;
    let exportsDir: string;
    let a: Awaited<ReturnType<typeof pendingPhoto>> & { email: string };
    let b: Awaited<ReturnType<typeof pendingPhoto>> & { email: string };
    let idsFile: string;
    let replayOut: { code: number; out: string[]; err: string[] };

    const restoredUrl = (login: string) => {
      const u = new URL(p.tdb.urls[login as 'mjk_api']);
      u.pathname = `/${restoredName}`;
      return u.href;
    };
    const replay = async (...args: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const files = new Map([['ids.txt', idsFile]]);
      const code = await runAdmin(
        ['deletion', 'replay', ...args],
        { DATABASE_URL: restoredUrl('mjk_api') },
        {
          out: (l) => out.push(l),
          err: (l) => err.push(l),
          readFile: async (f) => files.get(f) ?? Promise.reject(new Error('missing')),
          writeFile: async () => {},
        },
      );
      return { code, out, err };
    };
    const job = () =>
      accountDeleteJob({
        db: restoredWorker,
        env: {},
        keys,
        quarantineDir: join(dirs[0] as string, 'q'),
        originalsDir: restoredOriginals,
        exportsDir,
        r2: c,
      });

    beforeAll(async () => {
      if (container === '' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(container))
        throw new Error('PG_LOG_CONTAINER must name the PostgreSQL container');
      server.use(http.all(`${origin}/*`, () => passthrough()));
      const mk = async (prefix: string) => {
        const d = await mkdtemp(join(tmpdir(), `mjk-rr-${prefix}-`));
        dirs.push(d);
        return d;
      };
      const root = await mk('root');
      mkdirSync(join(root, 'q'));
      const [prodOriginals, staging, secrets, shims, tmp, restoreTarget] = await Promise.all(
        ['orig', 'staging', 'secrets', 'shims', 'tmp', 'restore'].map(mk),
      ).then((x) => x as string[]);
      exportsDir = await mk('exp');
      const quarantine = join(root, 'q');

      // 1. Production: members A and B, each with a published photo and their other rows.
      p = await openPassportDb();
      c = await minioBucket('mjk-rr-media');
      const publish = mediaPublishJob({
        db: p.worker,
        env: {},
        quarantineDir: quarantine,
        originalsDir: prodOriginals as string,
        r2: c,
      });
      const member = async (handle: string) => {
        const ph = await pendingPhoto(p, quarantine);
        await p.owner.query('UPDATE app_user SET handle = $2 WHERE id = $1', [ph.userId, handle]);
        const email = (await p.owner.query<{ email: string }>('SELECT email FROM app_user WHERE id = $1', [ph.userId]))
          .rows[0]?.email as string;
        await publish({ media_id: ph.id }, { signal });
        await p.addWishlist(ph.userId, (await p.visible(7)).id);
        await p.owner.query(`INSERT INTO visit_import (user_id, format, rows) VALUES ($1, 'csv', '[]')`, [ph.userId]);
        return { ...ph, handle, email };
      };
      a = await member('restore_ann');
      b = await member('restore_ben');
      expect(await listKeys(c)).toEqual(expect.arrayContaining([...a.keys, ...b.keys]));

      // 2. The backup role: a snapshot holding the dump and the originals.
      writeFileSync(join(secrets as string, 'restic_password'), `${rnd(24)}\n`);
      writeFileSync(
        join(secrets as string, 'r2_backup_put'),
        `[default]\naws_access_key_id=${accessKey}\naws_secret_access_key=${secretKey}\n`,
      );
      const env = {
        DATABASE_URL: p.tdb.urls.mjk_backup,
        MJK_R2_ENDPOINT: minioUrl,
        MJK_R2_BUCKET_BACKUP: `mjk-rr-bk-${process.pid}-${randomBytes(3).toString('hex')}`,
        MJK_R2_REGION: 'us-east-1',
      };
      const cfg = parseBackupConfig(env);
      if (!cfg.ok) throw new Error(cfg.code);
      const resticEnvironment = resticEnv(cfg.config, secrets as string);
      // The stand-in's bucket does not exist yet (R2's does): a scratch repository creates it, then the real one.
      await exec(resticBin, ['--no-cache', '--quiet', 'init'], {
        env: { ...resticEnvironment, RESTIC_REPOSITORY: `${cfg.config.repository}/scratch` },
      });
      await exec(resticBin, ['--no-cache', '--quiet', 'init'], { env: resticEnvironment });
      expect(
        await runBackup(env, {
          secretsDir: secrets as string,
          stagingDir: staging as string,
          originalsDir: prodOriginals as string,
          tmpDir: tmp as string,
          pgDumpBin: pgDumpShim(shims as string),
          resticBin,
        }),
      ).toBe(0);

      // 3. Production deletes A afterwards: the keys and the original go.
      await p.db
        .transaction()
        .execute((trx) =>
          requestDeletion(trx, { userId: a.userId, choice: 'all', actor: { kind: 'user', id: a.userId } }),
        );
      await accountDeleteJob({
        db: p.worker,
        env: {},
        keys,
        quarantineDir: quarantine,
        originalsDir: prodOriginals as string,
        exportsDir,
        r2: c,
      })({ user_id: a.userId }, { signal });
      const gone = await listKeys(c);
      for (const k of a.keys) expect(gone).not.toContain(k);
      expect(existsSync(join(prodOriginals as string, a.id))).toBe(false);

      // 4. The restore: restic into a temp dir, the dump into a new database of the cluster.
      await exec(resticBin, ['--no-cache', '--quiet', 'restore', 'latest', '--target', restoreTarget as string], {
        env: resticEnvironment,
        maxBuffer: 64 * 1024 * 1024,
      });
      restoredOriginals = join(restoreTarget as string, prodOriginals as string);
      const dump = join(restoreTarget as string, staging as string, 'mjk.dump');
      await inPg(['mkdir', '-p', '/tmp/mjk-rr']);
      try {
        await exec('docker', ['cp', dump, `${container}:/tmp/mjk-rr/mjk.dump`]);
        await inPg(['createdb', restoredName], 'postgres');
        await inPg(['pg_restore', '--exit-on-error', '-d', restoredName, '/tmp/mjk-rr/mjk.dump'], 'postgres');
      } finally {
        await inPg(['rm', '-rf', '/tmp/mjk-rr']);
      }
      await p.admin.query(`GRANT CONNECT ON DATABASE ${restoredName} TO mjk_api, mjk_worker`);
      restoredAdmin = new pg.Client({ connectionString: restoredUrl('admin') });
      await restoredAdmin.connect();
      restoredWorker = createDb(new pg.Pool({ connectionString: restoredUrl('mjk_worker'), max: 2, types: PG_TYPES }));

      // The snapshot still holds A in full, and nothing of what the replay will queue.
      expect((await restoredAdmin.query('SELECT 1 FROM app_user WHERE id = $1', [a.userId])).rowCount).toBe(1);
      expect(existsSync(join(restoredOriginals, a.id))).toBe(true);
      expect((await restoredAdmin.query('SELECT 1 FROM job')).rowCount).toBe(0);

      // 5. The ids file from production's audit_log (ids and choice codes only), the replay and the worker's job.
      const rows = await p.admin.query<{ id: string; choice: string }>(
        `SELECT target_id AS id, detail->>'choice' AS choice FROM audit_log WHERE action = 'user.delete'`,
      );
      expect(rows.rowCount).toBe(1);
      idsFile = `# since the snapshot\n${rows.rows.map((r) => `${r.id} ${r.choice}`).join('\n')}\n`;
      // The variants of A are back in R2 (as a stand-in for a restore that ran before the keys went): the job removes them.
      for (const k of a.keys) await c.put(k, 'x', { contentType: 'image/webp', cacheControl: 'no-store' });
      replayOut = await replay('--ids-file', 'ids.txt');
      const queued = await restoredAdmin.query<{ payload: { user_id: string } }>(
        `SELECT payload FROM job WHERE kind = '${ACCOUNT_DELETE_JOB}'`,
      );
      for (const j of queued.rows) await job()(j.payload, { signal });
      await restoredAdmin.query(`DELETE FROM job WHERE kind = '${ACCOUNT_DELETE_JOB}'`);
    }, 600_000);

    beforeEach(() => {
      server.use(http.all(`${origin}/*`, () => passthrough()));
    });

    afterAll(async () => {
      server.use(http.all(`${origin}/*`, () => passthrough()));
      await restoredAdmin?.end();
      await restoredWorker?.destroy();
      if (p !== undefined) await dropWhenIdle(p.admin, restoredName).catch(() => undefined);
      if (c !== undefined) await dropBucket(c);
      await p?.close();
      for (const d of dirs) await rm(d, { recursive: true, force: true });
    });

    it('the replay requested A once, and the job ran with no mail', async () => {
      expect(replayOut).toEqual({ code: 0, out: ['{"requested":1,"queued":0,"absent":0}'], err: [] });
      expect((await restoredAdmin.query("SELECT 1 FROM job WHERE kind LIKE 'mail%'")).rowCount).toBe(0);
    });

    it('the restored database holds no row of A, but the records kept on purpose', async () => {
      for (const text of [a.userId, a.email, a.handle]) {
        const tables = await holding(restoredAdmin, text);
        expect(
          tables.filter((t) => !KEPT.includes(t)),
          text,
        ).toEqual([]);
      }
      expect((await restoredAdmin.query('SELECT 1 FROM media WHERE user_id = $1', [a.userId])).rowCount).toBe(0);
      expect((await restoredAdmin.query('SELECT 1 FROM media_variant WHERE media_id = $1', [a.id])).rowCount).toBe(0);
    });

    it('no original and no key of A is left; B is untouched', async () => {
      expect(existsSync(join(restoredOriginals, a.id))).toBe(false);
      expect(existsSync(join(restoredOriginals, b.id))).toBe(true);
      const left = await listKeys(c);
      for (const k of a.keys) expect(left).not.toContain(k);
      for (const k of b.keys) expect(left).toContain(k);
      for (const text of [b.userId, b.email, b.handle])
        expect(await holding(restoredAdmin, text), text).toContain('app_user');
      expect((await restoredAdmin.query('SELECT 1 FROM media_variant WHERE media_id = $1', [b.id])).rowCount).toBe(4);
      expect((await restoredAdmin.query('SELECT 1 FROM visit WHERE user_id = $1', [b.userId])).rowCount).toBe(1);
    });

    it('a second replay counts A absent and changes nothing', async () => {
      const before = await rowCounts(restoredAdmin);
      expect(await replay('--ids-file', 'ids.txt')).toEqual({
        code: 0,
        out: ['{"requested":0,"queued":0,"absent":1}'],
        err: [],
      });
      expect(await rowCounts(restoredAdmin)).toEqual(before);
    });
  });
}
