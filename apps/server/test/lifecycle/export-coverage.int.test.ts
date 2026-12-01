import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SOR_TYPES } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dataExportJob } from '../../src/passport/export/job.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';
import { walkMember } from './fixtures.ts';
import { WALK_COLUMNS } from './walk.ts';

// P3d criterion 5 (A§10): the export holds the member's rows of every column the deletion walk finds. A walk column
// must be in COVERAGE (the section of export.json that carries those rows) or in OMITTED (with the reason it is
// left out); a new column in neither fails, so P6's tables must say where their rows go.

type Coverage = {
  /** The path of the section in export.json. */
  section: string;
  /** 'id': every id the table holds for the member is in the section; 'count': the section has as many rows. */
  match: 'id' | 'count';
  /** match 'id': the SQL expression of the table's value (default `id`) and the section's field (default `id`). */
  key?: string;
  field?: string;
  /** The rows of the column that the section is meant to hold, when it is fewer than all of them. */
  filter?: { sql: string; reason: string };
};

const SOR = SOR_TYPES.map((t) => `'${t}'`).join(', ');
const STATEMENT = `type IN (${SOR})`;
const STATEMENTS_REASON =
  'only the statement types (SOR_TYPES) are statements of reasons; an approval or a restore sends none (A§13.1)';

const COVERAGE: Record<string, Coverage> = {
  'audit_log.actor_id': { section: 'audit', match: 'id', key: 'id::text' },
  'audit_log.target_id': {
    section: 'audit',
    match: 'id',
    key: 'id::text',
    filter: {
      sql: `target_kind IN ('user', 'profile')`,
      reason: 'the export lists audit rows about the member or their profile',
    },
  },
  'content_ip_log.target_id': { section: 'content_ip_log', match: 'id', key: 'target_id', field: 'target_id' },
  'content_ip_log.user_id': { section: 'content_ip_log', match: 'count' },
  'data_export.user_id': { section: 'exports', match: 'count' },
  'invite.created_by': { section: 'staff.invites_created', match: 'id' },
  'media.decided_by': { section: 'staff.photos_decided', match: 'id' },
  'media.user_id': { section: 'photos', match: 'id' },
  'mk_list_version.published_by': { section: 'staff.lists_published', match: 'id' },
  'moderation_action.actor_id': { section: 'staff.actions_taken', match: 'id' },
  'moderation_action.affected_user_id': {
    section: 'statements',
    match: 'id',
    filter: { sql: STATEMENT, reason: STATEMENTS_REASON },
  },
  'moderation_action.target_id': {
    section: 'statements',
    match: 'id',
    filter: { sql: `${STATEMENT} AND target_kind IN ('user', 'profile')`, reason: STATEMENTS_REASON },
  },
  'museum_change.decided_by': { section: 'staff.changes_decided', match: 'id' },
  'museum_change.reporter_id': { section: 'change_reports', match: 'id' },
  'notice.target_id': {
    section: 'notices_about_me',
    match: 'id',
    filter: {
      sql: `target_kind = 'profile' AND category NOT IN ('appeal', 'csam', 'threat') AND decided_at IS NOT NULL`,
      reason:
        'only a profile notice has a user as target (an appeal targets an action or a notice); only decided ones, never csam or threat (review M2)',
    },
  },
  'passkey.user_id': { section: 'passkeys', match: 'count' },
  'posting.changed_by': { section: 'staff.posting_changed', match: 'count' },
  'review.user_id': { section: 'reviews', match: 'count' },
  'session.user_id': { section: 'sessions', match: 'count' },
  'visit.user_id': { section: 'visits', match: 'count' },
  'visit_import.user_id': { section: 'imports', match: 'count' },
  'wishlist.user_id': { section: 'wishlist', match: 'count' },
};

const OMITTED: Record<string, string> = {
  'email_code.pending': 'code rows are secrets (a code HMAC, a pending change): never exported (A§10)',
  'job.payload': 'the work queue, with sealed values (a mail address): transient, never exported (A§10)',
  'audit_log.detail': 'the export lists the audit rows (id, time, action, kinds) but never their detail (A§10)',
};

let p: PassportDb;
let quarantine: string;
let exportsDir: string;
let userId: string;
let json: Record<string, unknown>;

beforeAll(async () => {
  p = await openPassportDb();
  quarantine = await mkdtemp(join(tmpdir(), 'mjk-cov-q-'));
  exportsDir = await mkdtemp(join(tmpdir(), 'mjk-cov-exp-'));
  const originals = await mkdtemp(join(tmpdir(), 'mjk-cov-orig-'));
  const m = await walkMember(p, { quarantine, exportsDir }, { posting: true });
  userId = m.userId;
  await dataExportJob({ db: p.worker, exportsDir, originalsDir: originals, quarantineDir: quarantine })(
    { export_id: m.exportId },
    { signal: new AbortController().signal },
  );
  await rm(originals, { recursive: true, force: true });
  json = JSON.parse(readFileSync(join(exportsDir, m.exportId, 'export.json'), 'utf8'));
}, 180_000);
afterAll(async () => {
  await p?.close();
  for (const d of [quarantine, exportsDir]) if (d !== undefined) await rm(d, { recursive: true, force: true });
});

const sectionOf = (path: string): Record<string, unknown>[] => {
  let v: unknown = json;
  for (const k of path.split('.')) v = (v as Record<string, unknown>)[k];
  if (!Array.isArray(v)) throw new Error(`export.json has no list at ${path}`);
  return v as Record<string, unknown>[];
};

describe('the export covers every column of the deletion walk', () => {
  it('has every walk column in COVERAGE or OMITTED, and nothing else', () => {
    const named = [...Object.keys(COVERAGE), ...Object.keys(OMITTED)].sort();
    expect(named).toEqual([...WALK_COLUMNS].sort());
    expect(Object.keys(COVERAGE).filter((c) => c in OMITTED)).toEqual([]);
  });

  it('every filter and omission says why', () => {
    for (const c of Object.values(COVERAGE))
      if (c.filter !== undefined) expect(c.filter.reason.length).toBeGreaterThan(10);
    for (const r of Object.values(OMITTED)) expect(r.length).toBeGreaterThan(10);
  });

  it.each(Object.entries(COVERAGE))('%s is in export.json', async (column, c) => {
    const [table, col] = column.split('.') as [string, string];
    const where = `"${col}" = $1::uuid${c.filter === undefined ? '' : ` AND ${c.filter.sql}`}`;
    const rows = section(c);
    if (c.match === 'count') {
      const n = Number(
        (
          (await p.owner.query(`SELECT count(*) AS n FROM public."${table}" WHERE ${where}`, [userId])).rows[0] as {
            n: string;
          }
        ).n,
      );
      expect(n, `the seed has no row in ${column}`).toBeGreaterThan(0);
      expect(rows).toHaveLength(n);
    } else {
      const expected = (
        await p.owner.query(`SELECT ${c.key ?? 'id'}::text AS v FROM public."${table}" WHERE ${where}`, [userId])
      ).rows.map((r) => String(r.v));
      expect(expected.length, `the seed has no row in ${column}`).toBeGreaterThan(0);
      const held = rows.map((r) => String(r[c.field ?? 'id']));
      expect(held).toEqual(expect.arrayContaining(expected));
    }
  });

  function section(c: Coverage) {
    return sectionOf(c.section);
  }
});
