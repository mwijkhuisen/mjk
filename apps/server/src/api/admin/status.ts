import { AdminStatus } from '@mjk/contracts';
import { sql } from 'kysely';
import { mailCap, mailSentThisMonth, nearCap } from '../../mail/budget.ts';
import { GUARD_DIR } from '../../media/limits.ts';
import { readDisk, readMark } from '../../status/guard.ts';
import { type AdminMount, requireStaff } from '../admin.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { sendJson } from '../respond.ts';

// The status panel (P3c K5, A§14): GET /api/admin/status for a moderator or an admin. Codes and counts only: job
// kinds, states and `last_error` codes (all CHECKed to ^[a-z_]{1,40}$), counts, ages in seconds, the sync runs'
// fixed codes and counts, the guard files' timestamp and result code, the mail count against the cap. No path,
// address, email, secret or free text; the contract is strict, so a field that is not in it cannot leave.

const AGE = (column: ReturnType<typeof sql>) =>
  sql<number | null>`floor(extract(epoch FROM now() - min(${column})))::int`;
const age = (n: number | null): number | null => (n === null ? null : Math.max(0, n));

export const mountStatus: AdminMount = (admin, { db, guardDir }) => {
  admin.get('/status', async (c) => {
    const staff = requireStaff(c);
    const dir = guardDir ?? GUARD_DIR;
    const jobs = await db
      .selectFrom('job')
      .select(['kind', 'state', sql<number>`count(*)::int`.as('count')])
      .groupBy(['kind', 'state'])
      .orderBy('kind')
      .orderBy('state')
      .execute();
    const failed = await db
      .selectFrom('job')
      .select(['kind', 'last_error', sql<number>`count(*)::int`.as('count')])
      .where('state', '=', 'failed')
      .groupBy(['kind', 'last_error'])
      .orderBy('kind')
      .orderBy('last_error')
      .execute();
    const runs = await db.selectFrom('museum_sync_run').selectAll().orderBy('id', 'desc').limit(5).execute();
    const photos = await db
      .selectFrom('media as md')
      .innerJoin('app_user as u', 'u.id', 'md.user_id')
      .select(AGE(sql`md.created_at`).as('oldest'))
      .where('md.state', '=', 'pending_review')
      .where('md.review_id', 'is not', null)
      .where('u.status', '=', 'active')
      .executeTakeFirstOrThrow();
    const notices = await db
      .selectFrom('notice')
      .select(AGE(sql`received_at`).as('oldest'))
      .where('decision', 'is', null)
      .where('category', '<>', 'appeal')
      .executeTakeFirstOrThrow();
    const changes = await db
      .selectFrom('museum_change')
      .select(AGE(sql`created_at`).as('oldest'))
      .where('state', '=', 'pending')
      .executeTakeFirstOrThrow();
    // The match queue is an admin's: a moderator gets null, an empty queue is a null age.
    const matches =
      staff.user.role === 'admin'
        ? await db
            .selectFrom('museum_source_row')
            .select(AGE(sql`fetched_at`).as('oldest'))
            .where('match_state', 'in', ['new', 'ambiguous'])
            .where('gone_since_run_id', 'is', null)
            .executeTakeFirstOrThrow()
        : null;
    const cap = mailCap(process.env);
    const count = await mailSentThisMonth(db);
    const [backup, drill, disk] = await Promise.all([readMark(dir, 'backup'), readMark(dir, 'drill'), readDisk(dir)]);
    return sendJson(
      c,
      AdminStatus,
      {
        jobs,
        failed,
        sync_runs: runs.map((r) => ({
          id: r.id,
          mode: r.mode,
          started_at: r.started_at.toISOString(),
          finished_at: r.finished_at === null ? null : r.finished_at.toISOString(),
          wikidata_rows: r.wikidata_rows,
          rce_rows: r.rce_rows,
          outcome: r.outcome,
          code: r.code,
          accept_drop: r.accept_drop,
          accept_changes: r.accept_changes,
          counts: r.counts,
        })) as AdminStatus['sync_runs'],
        backup,
        drill,
        disk,
        queues: {
          photos: age(photos.oldest),
          notices: age(notices.oldest),
          changes: age(changes.oldest),
          matches: matches === null ? null : age(matches.oldest),
        },
        mail: { count, cap: cap ?? null, near: cap !== undefined && nearCap(count, cap) },
      },
      CACHE_PRIVATE,
    );
  });
};
