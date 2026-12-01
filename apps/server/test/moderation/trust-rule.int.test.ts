import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Logger } from '../../src/lib/log.ts';
import { setTrust } from '../../src/moderation/trust.ts';
import { trustPromoteJob } from '../../src/worker/trust.ts';
import { type AuthDb, openAuthDb } from '../auth/fixtures.ts';

// P3c PR 2 (owner Q3): the trust rule as the worker sees it. The `trust_promote` job runs as mjk_worker; a
// moderator's setTrust runs as mjk_api. Fixtures are the superuser's. (The function's own conditions are in
// trust-fn.int.test.ts; the on-approval promotion belongs to the publish job.)

let a: AuthDb;
let museumId: string;
beforeAll(async () => {
  a = await openAuthDb();
  museumId = (
    await a.admin.query<{ id: string }>("INSERT INTO museum (slug, name) VALUES ('rule-museum', 'Museum') RETURNING id")
  ).rows[0]?.id as string;
}, 120_000);
afterAll(() => a.close());

/** A member of `age` (an interval) with `approved` approved photos. */
async function member(age: string, approved: number, status = 'active') {
  const u = await a.newUser({ status });
  await a.admin.query('UPDATE app_user SET created_at = now() - $2::interval WHERE id = $1', [u.id, age]);
  for (let i = 0; i < approved; i++)
    await a.admin.query(
      `INSERT INTO media (user_id, museum_id, type, state, declared_size, chunk_count, sha256, width, height,
         public_key, consents_at)
       VALUES ($1, $2, 'image/jpeg', 'approved', 1000, 1, $3, 100, 100, $4, now())`,
      [u.id, museumId, randomBytes(32), randomBytes(16).toString('hex')],
    );
  return u.id;
}
const trusted = async (id: string) =>
  (await a.admin.query('SELECT 1 FROM app_user WHERE id = $1 AND trusted_at IS NOT NULL', [id])).rowCount === 1;
const audit = async (id: string) =>
  (await a.admin.query('SELECT actor_kind, action, detail FROM audit_log WHERE target_id = $1 ORDER BY id', [id])).rows;

/** One run of the job; returns what it logged. */
async function runJob() {
  const lines: [unknown, string][] = [];
  const logger: Logger = { info: (f, m) => lines.push([f, m]), warn: () => {}, error: () => {} };
  await trustPromoteJob(a.worker, logger)({}, { signal: new AbortController().signal });
  return lines;
}

it('promotes the member with 3 approved photos and a 14-day account, with one audit row; the others wait', async () => {
  const ready = await member('14 days', 3);
  const tooYoung = await member('13 days', 3);
  const tooFew = await member('30 days', 2);
  const banned = await member('30 days', 3, 'banned');

  expect(await runJob()).toEqual([[{ promoted: 1 }, 'trust_promote']]);
  expect(await trusted(ready)).toBe(true);
  expect(await audit(ready)).toEqual([{ actor_kind: 'system', action: 'user.trust', detail: { automatic: true } }]);
  for (const id of [tooYoung, tooFew, banned]) {
    expect(await trusted(id)).toBe(false);
    expect(await audit(id)).toEqual([]);
  }
  // A second run finds nothing new.
  expect(await runJob()).toEqual([[{ promoted: 0 }, 'trust_promote']]);
});

it('a revoke holds the member: the job never promotes, until a moderator sets trust by hand', async () => {
  const id = await member('30 days', 3);
  expect(await a.db.transaction().execute((trx) => setTrust(trx, id, false))).toBe(true);
  expect(await runJob()).toEqual([[{ promoted: 0 }, 'trust_promote']]);
  expect(await trusted(id)).toBe(false);

  // Trust by hand lifts the hold; a later revoke sets it again and nothing re-promotes.
  expect(await a.db.transaction().execute((trx) => setTrust(trx, id, true))).toBe(true);
  expect(
    (await a.admin.query('SELECT trust_hold_at FROM app_user WHERE id = $1', [id])).rows[0].trust_hold_at,
  ).toBeNull();
  expect(await trusted(id)).toBe(true);
  await a.db.transaction().execute((trx) => setTrust(trx, id, false));
  expect(await runJob()).toEqual([[{ promoted: 0 }, 'trust_promote']]);
  expect(await trusted(id)).toBe(false);
});

it('a member who is banned after qualifying is not promoted', async () => {
  const id = await member('30 days', 3);
  await a.admin.query("UPDATE app_user SET status = 'banned' WHERE id = $1", [id]);
  expect(await runJob()).toEqual([[{ promoted: 0 }, 'trust_promote']]);
  expect(await trusted(id)).toBe(false);
});
