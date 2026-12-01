import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memoryLogger } from '../../src/lib/log.ts';
import {
  ACCOUNT_DELETE_JOB,
  accountDeleteJob,
  type DeletionChoice,
  requestDeletion,
} from '../../src/lifecycle/deletion.ts';
import { memoryMailer } from '../../src/mail/mailer.ts';
import { MAIL_DELETION_OWNER_JOB, MAIL_NOTICE_JOB } from '../../src/mail/payloads.ts';
import type { R2Client } from '../../src/media/r2.ts';
import { mailJobs } from '../../src/worker/mail.ts';
import { tablesHolding } from '../auth/fixtures.ts';
import { makeTestKeys } from '../auth/test-keys.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';
import { type WalkMember, walkMember } from './fixtures.ts';
import { FK_ACTIONS, fkColumns, references, UUID_COLUMNS, uuidColumns, WALK_COLUMNS } from './walk.ts';

// P3d criteria 1 and 2 (A§13.5): the deletion walk. Every column that can hold a user's id is read from the schema
// (foreign keys from pg_catalog, the bare and polymorphic ids and the jsonb holders from the committed lists in
// walk.ts); a new column that is in none of them fails here, so P6's tables must join the walk. A member with a row
// in every column is deleted; what is left of them is exactly what A§13.5 keeps on purpose.

const keys = makeTestKeys();
const ENV = {
  MJK_BRAND_NAME: ['Test', 'Brand'].join(''),
  MJK_DOMAIN: 'example.test',
  MJK_CONTACT_EMAIL: 'owner@example.test',
  MJK_MAIL_CAP: '300',
};
const signal = new AbortController().signal;

let p: PassportDb;
let quarantine: string;
let originals: string;
let exportsDir: string;
const dirs = () => ({ quarantine, exportsDir });

beforeAll(async () => {
  p = await openPassportDb();
  quarantine = await mkdtemp(join(tmpdir(), 'mjk-walk-q-'));
  originals = await mkdtemp(join(tmpdir(), 'mjk-walk-orig-'));
  exportsDir = await mkdtemp(join(tmpdir(), 'mjk-walk-exp-'));
}, 180_000);
afterAll(async () => {
  await p?.close();
  for (const d of [quarantine, originals, exportsDir])
    if (d !== undefined) await rm(d, { recursive: true, force: true });
});

const colOf = (r: { table: string; column: string }) => `${r.table}.${r.column}`;
const one = async <T>(text: string, params: unknown[] = []): Promise<T | undefined> =>
  (await p.owner.query(text, params)).rows[0] as T | undefined;
const count = async (text: string, params: unknown[] = []) => Number((await one<{ n: string }>(text, params))?.n ?? 0);

describe('the walk covers every column that can hold a user id', () => {
  it('classifies every uuid column of the schema, and lists no column that is gone', async () => {
    const fks = new Set((await fkColumns(p.owner)).map(colOf));
    const all = await uuidColumns(p.owner);
    const unclassified = all.filter((c) => !fks.has(c) && !(c in UUID_COLUMNS));
    expect(
      unclassified,
      'a uuid column the walk does not know: classify it in walk.ts (user, polymorphic, not_user)',
    ).toEqual([]);
    expect(Object.keys(UUID_COLUMNS).filter((c) => !all.includes(c))).toEqual([]);
    // No column is in both lists.
    expect(Object.keys(UUID_COLUMNS).filter((c) => fks.has(c))).toEqual([]);
  });

  it('pins every foreign key to app_user and its ON DELETE action', async () => {
    const found = Object.fromEntries((await fkColumns(p.owner)).map((f) => [colOf(f), f.onDelete]));
    expect(found).toEqual(FK_ACTIONS);
  });

  it(`walks ${WALK_COLUMNS.length} columns: ${WALK_COLUMNS.join(', ')}`, () => {
    expect(WALK_COLUMNS).toHaveLength(17 + 5 + 3);
    expect(new Set(WALK_COLUMNS).size).toBe(WALK_COLUMNS.length);
  });

  it('a seeded member has a row in every column of the walk', async () => {
    const m = await walkMember(p, dirs(), { posting: true });
    const have = (await references(p.owner, m.userId)).map(colOf);
    expect(WALK_COLUMNS.filter((c) => !have.includes(c))).toEqual([]);
  });
});

/** No R2 here (the keys run on MinIO in delete-account.int.test.ts): a client whose DELETE does nothing. */
const r2 = { delete: async () => {} } as unknown as R2Client;
const job = () =>
  accountDeleteJob({ db: p.worker, env: {}, keys, quarantineDir: quarantine, originalsDir: originals, exportsDir, r2 });
const request = (m: WalkMember, choice: DeletionChoice) =>
  p.db
    .transaction()
    .execute((trx) => requestDeletion(trx, { userId: m.userId, choice, actor: { kind: 'user', id: m.userId } }));

/** The records kept on purpose (A§13.5): audit rows, and the notices and actions that name the member's profile. */
const KEPT = [
  'audit_log.actor_id',
  'audit_log.detail',
  'audit_log.target_id',
  'content_ip_log.target_id',
  'moderation_action.target_id',
  'notice.target_id',
];

/** Deletes a member, drains the two mail jobs (and the consumed `account_delete` row), returns the sent mails. */
async function deleteMember(m: WalkMember, choice: DeletionChoice) {
  expect(await request(m, choice)).toBe('requested');
  expect(await job()({ user_id: m.userId }, { signal })).toBe('consumed');
  const mem = memoryMailer();
  const mails = mailJobs({ db: p.worker, keys, mailer: mem.mailer, logger: memoryLogger().logger, env: ENV });
  for (const kind of [MAIL_NOTICE_JOB, MAIL_DELETION_OWNER_JOB]) {
    const row = await one<{ id: string; payload: unknown }>(
      `SELECT id, payload FROM job WHERE kind = $1 AND payload->>'user_id' = $2`,
      [kind, m.userId],
    );
    expect(await mails[kind]?.(row?.payload, { signal })).toBe('consumed');
    await p.owner.query('DELETE FROM job WHERE id = $1', [row?.id]);
  }
  await p.owner.query(`DELETE FROM job WHERE kind = $1 AND payload->>'user_id' = $2`, [ACCOUNT_DELETE_JOB, m.userId]);
  return mem.sent();
}

describe.each(['all', 'keep'] as const)('the deletion walk, choice "%s"', (choice) => {
  it('leaves nothing of the member but the records kept on purpose, and the other member whole', async () => {
    const m = await walkMember(p, dirs(), { posting: true });
    const other = await walkMember(p, dirs());
    const otherBefore = await references(p.owner, other.userId);
    expect(otherBefore.map(colOf).sort()).toEqual(WALK_COLUMNS.filter((c) => c !== 'posting.changed_by'));

    await deleteMember(m, choice);

    expect(await count('SELECT count(*) AS n FROM app_user WHERE id = $1', [m.userId])).toBe(0);
    const left = await references(p.owner, m.userId);
    expect(left.map(colOf)).toEqual(KEPT);
    // What the kept rows hold: the audit trail (the request, the erasure, the seeded rows), the two actions and the
    // notice about the profile, the sign-up row's target; their member columns are null.
    expect(Object.fromEntries(left.map((r) => [colOf(r), r.count]))).toMatchObject({
      'moderation_action.target_id': 2,
      'notice.target_id': 1,
      'content_ip_log.target_id': 1,
      'audit_log.detail': 1,
    });
    expect(
      await one('SELECT user_id FROM content_ip_log WHERE target_id = $1 AND target_kind = $2', [m.userId, 'app_user']),
    ).toEqual({ user_id: null });

    // The address only in a notice the member filed, the handle only in its reservation.
    expect(await tablesHolding(p, m.email)).toEqual(['notice']);
    expect(await tablesHolding(p, m.handle)).toEqual(['handle_reservation']);
    expect(
      await count('SELECT count(*) AS n FROM notice WHERE notifier_email = $1 AND target_kind = $2', [
        m.email,
        'review',
      ]),
    ).toBe(1);
    // The posting row stays, without the member.
    expect(await one('SELECT changed_by FROM posting')).toEqual({ changed_by: null });

    // The other member: every row still there.
    expect(await references(p.owner, other.userId)).toEqual(otherBefore);
    expect(await count('SELECT count(*) AS n FROM app_user WHERE id = $1', [other.userId])).toBe(1);
  });
});

describe('"keep reviews"', () => {
  it('the kept review holds no user id and its revisions are gone', async () => {
    const m = await walkMember(p, dirs());
    await deleteMember(m, 'keep');
    const r = await one<Record<string, unknown>>('SELECT * FROM review WHERE id = $1', [m.reviewId]);
    expect(r).toMatchObject({ user_id: null, visit_id: null, former_member: true, state: 'visible' });
    expect(JSON.stringify(r)).not.toContain(m.userId);
    expect(await count('SELECT count(*) AS n FROM review_revision WHERE review_id = $1', [m.reviewId])).toBe(0);
    // The member's other review (removed) went; nothing of the member stays in review or visit.
    expect(await count('SELECT count(*) AS n FROM review WHERE user_id = $1', [m.userId])).toBe(0);
    expect(await count('SELECT count(*) AS n FROM visit WHERE user_id = $1', [m.userId])).toBe(0);
  });

  it('"delete everything" removes the review too', async () => {
    const m = await walkMember(p, dirs());
    await deleteMember(m, 'all');
    expect(await count('SELECT count(*) AS n FROM review WHERE id = $1', [m.reviewId])).toBe(0);
  });
});
