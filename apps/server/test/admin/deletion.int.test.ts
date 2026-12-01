import pg from 'pg';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { waitPoll } from '../../src/admin/deletion.ts';
import { type Harness, openHarness } from './harness.ts';

// `admin deletion replay` as mjk_api: the ids file, the counts, the re-queue of `deleted` accounts and --wait's
// exit codes. The restore itself is test/lifecycle/restore-replay.int.test.ts.

let h: Harness;
let root: pg.Client;
const ids: Record<string, string> = {};
const UNKNOWN = '99999999-9999-4999-8999-999999999999';

async function member(name: string, status = 'active'): Promise<string> {
  const r = await root.query<{ id: string }>(
    `INSERT INTO app_user (email, email_verified_at, handle, display_name, age_confirmed_at, terms_version, terms_accepted_at, status)
     VALUES ($1, now(), $2::text, $2::text, now(), 'v1', now(), $3) RETURNING id`,
    [`${name}@example.org`, name, status],
  );
  return (r.rows[0] as { id: string }).id;
}
const q = async <T>(text: string, params: unknown[] = []) => (await root.query(text, params)).rows as T[];
const jobs = () => q<{ state: string }>(`SELECT state FROM job WHERE kind = 'account_delete' ORDER BY id`);

beforeAll(async () => {
  h = await openHarness();
  root = new pg.Client({ connectionString: h.db.urls.admin });
  await root.connect();
  waitPoll.ms = 40;
});
afterAll(async () => {
  await root?.end();
  await h?.close();
});
beforeEach(async () => {
  await root.query('DELETE FROM job');
});

it('requests the file, re-queues deleted accounts and prints counts only', async () => {
  ids.a = await member('ann');
  ids.b = await member('bob', 'banned');
  ids.c = await member('cas');
  await root.query(
    `UPDATE app_user SET status = 'deleted', deletion_choice = 'keep', deleted_at = now() WHERE id = $1`,
    [ids.c],
  );
  h.files.set('ids.txt', `# restore\n${ids.a} keep\n\n${ids.b}\n${UNKNOWN}\n`);
  const r = await h.admin('deletion', 'replay', '--ids-file', 'ids.txt');
  expect(r).toEqual({ code: 0, out: ['{"requested":2,"queued":1,"absent":1}'], err: [] });
  expect(
    await q('SELECT handle, status, deletion_choice FROM app_user WHERE id = ANY($1) ORDER BY handle', [
      [ids.a, ids.b, ids.c],
    ]),
  ).toEqual([
    { handle: 'ann', status: 'deleted', deletion_choice: 'keep' },
    { handle: 'bob', status: 'deleted', deletion_choice: 'all' },
    { handle: 'cas', status: 'deleted', deletion_choice: 'keep' },
  ]);
  const queued = await q<{ payload: { user_id: string; replay: boolean } }>(
    `SELECT payload FROM job WHERE kind = 'account_delete'`,
  );
  expect(queued.map((j) => j.payload.user_id).sort()).toEqual([ids.a, ids.b, ids.c].sort());
  for (const j of queued) expect(j.payload.replay).toBe(true);
  const audits = await q<{ detail: unknown; actor_kind: string }>(
    `SELECT detail, actor_kind FROM audit_log WHERE action = 'user.delete' ORDER BY detail->>'choice', target_id`,
  );
  expect(audits).toHaveLength(3);
  for (const a of audits) expect(a).toMatchObject({ actor_kind: 'system', detail: { replay: true } });
  expect(JSON.stringify(r)).not.toContain('example.org');
});

it('with no file it still re-queues a deleted account that has no open job, and only that', async () => {
  const r = await h.admin('deletion', 'replay');
  expect(r.out).toEqual(['{"requested":0,"queued":3,"absent":0}']);
  expect(await h.admin('deletion', 'replay')).toMatchObject({ out: ['{"requested":0,"queued":0,"absent":0}'] });
  expect(await jobs()).toHaveLength(3);
});

it('a bad line exits 64 naming its number, and nothing changes', async () => {
  const d = await member('dan');
  h.files.set('bad.txt', `${d}\nnot-a-uuid\n`);
  const r = await h.admin('deletion', 'replay', '--ids-file', 'bad.txt');
  expect(r).toEqual({ code: 64, out: [], err: ['admin: bad_line_2'] });
  expect((await q<{ status: string }>('SELECT status FROM app_user WHERE id = $1', [d]))[0]?.status).toBe('active');
  expect((await h.admin('deletion', 'replay', '--ids-file', 'missing.txt')).code).toBe(64);
  expect((await h.admin('deletion', 'replay', '--timeout-s', '5')).code).toBe(64);
  expect((await h.admin('deletion', 'replay', '--wait', '--timeout-s', '0')).code).toBe(64);
  expect(await jobs()).toEqual([]);
});

it('reads the ids from stdin with -', async () => {
  const e = await member('eve');
  h.files.set('/dev/stdin', `${e}\n`);
  expect(await h.admin('deletion', 'replay', '--ids-file', '-')).toMatchObject({
    code: 0,
    out: ['{"requested":1,"queued":3,"absent":0}'],
  });
  h.files.delete('/dev/stdin');
});

const settle = (state: string) =>
  setTimeout(() => root.query(`UPDATE job SET state = $1, finished_at = now()`, [state]), 300);

it('--wait exits 0 once no job is queued or running', async () => {
  const t = settle('done');
  const r = await h.admin('deletion', 'replay', '--wait', '--timeout-s', '20');
  clearTimeout(t);
  expect(r.code).toBe(0);
});

it('--wait exits 70 when a job ended failed since the command started', async () => {
  const t = settle('failed');
  const r = await h.admin('deletion', 'replay', '--wait', '--timeout-s', '20');
  clearTimeout(t);
  expect(r.code).toBe(70);
});

it('--wait exits 75 past the timeout', async () => {
  await root.query(`UPDATE job SET state = 'done'`);
  const f = await member('fay', 'banned');
  h.files.set('f.txt', f);
  expect((await h.admin('deletion', 'replay', '--ids-file', 'f.txt', '--wait', '--timeout-s', '1')).code).toBe(75);
});
