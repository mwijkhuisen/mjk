import { sql } from 'kysely';
import type { Command } from './cli.ts';

// `admin beta report` (P4 Q3, #87; the owner's definitions of 2026-12-03 in docs/plan/phases/p4-beta.md): the
// aggregates of #24's gate questions as Markdown, for the owner to paste into #24, a public issue. Counts, shares,
// medians and dates only: never an id, a handle, an address, a museum name or a member's text, and a weekly
// moderation count of 1 or 2 prints as `<3`, and so does gate 3's n, with no median below 3. One READ ONLY,
// REPEATABLE READ transaction: every figure comes from one snapshot and nothing can be written (no audit row: a
// read, like `list show`). Weeks are ISO weeks in Europe/Amsterdam.

const WEEKS = 12;

/** Monday 00:00 (Amsterdam, local time) of the first week of the period. */
const FIRST = sql`date_trunc('week', now() AT TIME ZONE 'Europe/Amsterdam') - ${sql.lit(WEEKS - 1)} * interval '1 week'`;
const START = sql`((${FIRST}) AT TIME ZONE 'Europe/Amsterdam')`;

/** The members counted: staff and accounts awaiting erasure are left out. */
const MEMBER = sql`SELECT id, created_at FROM app_user WHERE role = 'user' AND status <> 'deleted'`;
/** A member's activity by time: a visit (an earlier one too), a wishlist add, a review written or edited, a photo. */
const ACTIVITY = sql`SELECT a.user_id, a.at FROM (
    SELECT user_id, created_at AS at FROM visit
    UNION ALL SELECT user_id, created_at FROM wishlist
    UNION ALL SELECT user_id, created_at FROM review WHERE user_id IS NOT NULL
    UNION ALL SELECT user_id, edited_at FROM review WHERE user_id IS NOT NULL AND edited_at IS NOT NULL
    UNION ALL SELECT user_id, created_at FROM media WHERE review_id IS NOT NULL
  ) a JOIN member m ON m.id = a.user_id`;
/**
 * The first approval or rejection of each photo. The upload time comes from the photo's uuidv7 id, because a
 * rejection deletes the media row (media_delete) and a second approval after a failed publish adds a row.
 */
const PHOTO_DECISION = sql`SELECT DISTINCT ON (target_id) created_at AS at,
    extract(epoch FROM created_at - uuid_extract_timestamp(target_id))::float8 AS wait_s
  FROM moderation_action WHERE target_kind = 'media' AND type IN ('approve', 'reject')
  ORDER BY target_id, created_at`;
const WITH = sql`WITH member AS (${MEMBER}), activity AS (${ACTIVITY}), photo_decision AS (${PHOTO_DECISION})`;

type Week = {
  week: string;
  current: boolean;
  new_members: number;
  active: number;
  visits: number;
  earlier: number;
  reviews: number;
  photos: number;
  notices: number;
  appeals: number;
  photo_decisions: number;
  change_reports: number;
  sync_applied: number;
  sync_runs: number;
};

type Summary = {
  now_local: string;
  cohort: number;
  returned: number;
  active: number;
  reviews: number;
  photos: number;
  list_date: string | null;
  list_n: number | null;
  list_reviewed: number;
  db_mib: number;
};

type Wait = { kind: 'notices' | 'appeals' | 'photos' | 'change reports'; n: number; median_s: number };

const small = (n: number) => (n === 1 || n === 2 ? '<3' : String(n));
const pct = (k: number, n: number) => (n === 0 ? '–' : `${Math.round((100 * k) / n)} %`);
const ratio = (k: number, n: number) => (n === 0 ? '–' : (k / n).toFixed(1));

export const betaReport: Command['run'] = async (ctx) => {
  const { weeks, s, waits } = await ctx.db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (trx) => {
      // The report holds ACCESS SHARE on a dozen tables until it ends; a migration from mjk-update waiting behind
      // it would hold up every api query on that table. 60 s caps it (57014: runAdmin's `admin: failed`, exit 1).
      await sql`SET LOCAL statement_timeout = '60s'`.execute(trx);
      const weeks = await sql<Week>`${WITH},
        wk AS (
          SELECT w, w AT TIME ZONE 'Europe/Amsterdam' AS s, (w + interval '1 week') AT TIME ZONE 'Europe/Amsterdam' AS e
          FROM generate_series(${FIRST}, date_trunc('week', now() AT TIME ZONE 'Europe/Amsterdam'), interval '1 week') AS w
        )
        SELECT to_char(wk.w, 'IYYY-"W"IW') AS week, now() < wk.e AS current,
          (SELECT count(*) FROM member WHERE created_at >= wk.s AND created_at < wk.e)::int AS new_members,
          (SELECT count(DISTINCT user_id) FROM activity WHERE at >= wk.s AND at < wk.e)::int AS active,
          (SELECT count(*) FROM visit v JOIN member m ON m.id = v.user_id
            WHERE v.source = 'manual' AND v.created_at >= wk.s AND v.created_at < wk.e)::int AS visits,
          (SELECT count(*) FROM visit v JOIN member m ON m.id = v.user_id
            WHERE v.source IN ('bulk', 'import') AND v.created_at >= wk.s AND v.created_at < wk.e)::int AS earlier,
          (SELECT count(*) FROM review r JOIN member m ON m.id = r.user_id
            WHERE r.created_at >= wk.s AND r.created_at < wk.e)::int AS reviews,
          (SELECT count(*) FROM media x JOIN member m ON m.id = x.user_id
            WHERE x.review_id IS NOT NULL AND x.state IN ('approved', 'pending_review')
              AND x.created_at >= wk.s AND x.created_at < wk.e)::int AS photos,
          (SELECT count(*) FROM notice
            WHERE category <> 'appeal' AND received_at >= wk.s AND received_at < wk.e)::int AS notices,
          (SELECT count(*) FROM notice
            WHERE category = 'appeal' AND received_at >= wk.s AND received_at < wk.e)::int AS appeals,
          (SELECT count(*) FROM photo_decision WHERE at >= wk.s AND at < wk.e)::int AS photo_decisions,
          (SELECT count(*) FROM museum_change
            WHERE origin = 'report' AND created_at >= wk.s AND created_at < wk.e)::int AS change_reports,
          (SELECT count(*) FROM museum_sync_run
            WHERE outcome = 'applied' AND started_at >= wk.s AND started_at < wk.e)::int AS sync_applied,
          (SELECT count(*) FROM museum_sync_run WHERE started_at >= wk.s AND started_at < wk.e)::int AS sync_runs
        FROM wk ORDER BY wk.w`.execute(trx);

      // Gate 1 (owner, 2026-12-03): members signed up at least 56 days ago who logged a visit one at a time (not the
      // sign-up's "already visited" ticks, not an import) within 7 days of signing up; returned = any activity in
      // days 28-55, the same window for everyone.
      const summary = await sql<Summary>`${WITH},
        cohort AS (
          SELECT m.id, m.created_at FROM member m
          WHERE m.created_at <= now() - interval '56 days'
            AND EXISTS (SELECT 1 FROM visit v WHERE v.user_id = m.id AND v.source = 'manual'
              AND v.created_at >= m.created_at AND v.created_at < m.created_at + interval '7 days')
        )
        SELECT to_char(now() AT TIME ZONE 'Europe/Amsterdam', 'YYYY-MM-DD HH24:MI') AS now_local,
          (SELECT count(*) FROM cohort)::int AS cohort,
          (SELECT count(*) FROM cohort c WHERE EXISTS (SELECT 1 FROM activity a WHERE a.user_id = c.id
            AND a.at >= c.created_at + interval '28 days' AND a.at < c.created_at + interval '56 days'))::int AS returned,
          (SELECT count(DISTINCT user_id) FROM activity WHERE at >= ${START})::int AS active,
          (SELECT count(*) FROM review r JOIN member m ON m.id = r.user_id WHERE r.created_at >= ${START})::int AS reviews,
          (SELECT count(*) FROM media x JOIN member m ON m.id = x.user_id
            WHERE x.review_id IS NOT NULL AND x.state IN ('approved', 'pending_review')
              AND x.created_at >= ${START})::int AS photos,
          (SELECT published_on::text FROM mk_list) AS list_date,
          (SELECT n FROM mk_list)::int AS list_n,
          (SELECT count(*) FROM mk_list l JOIN mk_list_member mm ON mm.list_version_id = l.list_version_id
            WHERE EXISTS (SELECT 1 FROM review r WHERE r.museum_id = mm.museum_id AND r.state = 'visible'))::int
            AS list_reviewed,
          round(pg_database_size(current_database()) / 1048576.0)::int AS db_mib`.execute(trx);

      // Gate 3: decisions made in the period. A superseded change report also has a decided_at, but nobody decided it.
      const waits = await sql<Wait>`${WITH}
        SELECT kind, count(*)::int AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_s) AS median_s
        FROM (
          SELECT 'notices' AS kind, decided_at AS at, extract(epoch FROM decided_at - received_at)::float8 AS wait_s
            FROM notice WHERE category <> 'appeal' AND decided_at IS NOT NULL
          UNION ALL SELECT 'appeals', decided_at, extract(epoch FROM decided_at - received_at)::float8
            FROM notice WHERE category = 'appeal' AND decided_at IS NOT NULL
          UNION ALL SELECT 'photos', at, wait_s FROM photo_decision
          UNION ALL SELECT 'change reports', decided_at, extract(epoch FROM decided_at - created_at)::float8
            FROM museum_change WHERE origin = 'report' AND state IN ('applied', 'rejected')
        ) d
        WHERE at >= ${START}
        GROUP BY kind`.execute(trx);

      return { weeks: weeks.rows, s: summary.rows[0] as Summary, waits: waits.rows };
    });

  const out = ctx.io.out;
  const first = weeks[0]?.week ?? '';
  const last = weeks.at(-1)?.week ?? '';
  out(`## Beta report, ${s.now_local} (Europe/Amsterdam)`);
  out('');
  out(
    `Weeks ${first} to ${last}, the current week so far. Members are accounts with the role \`user\` that are not ` +
      'awaiting erasure (staff are left out). Active: logged a visit (earlier visits count), added to the wishlist, ' +
      'wrote or edited a review, or attached a photo to a review (in any state); sign-ins are not recorded. Rows of ' +
      'deleted accounts and removed photos are gone. Visits are logged one at a time; earlier visits are the ' +
      'sign-up\'s "already visited" ticks and imports. Reviews counts every review written, removed ones too; the ' +
      'coverage counts Museumkaart museums with a visible review by anyone. Photos: attached to a review, approved ' +
      "or waiting; a photo's wait runs from its upload. Notices, appeals and photo decisions of 1 or 2 in a week show " +
      "as <3, and so does gate 3's n, with no median below 3.",
  );
  out('');
  out(
    '| Week | New members | Active | Visits | Earlier visits | Reviews | Photos | Notices | Appeals | Photo decisions | ' +
      'Change reports | Sync runs applied |',
  );
  out(`|---|${'---:|'.repeat(11)}`);
  for (const w of weeks) {
    out(
      `| ${w.week}${w.current ? ' (so far)' : ''} | ${w.new_members} | ${w.active} | ${w.visits} | ${w.earlier} | ` +
        `${w.reviews} | ${w.photos} | ${small(w.notices)} | ${small(w.appeals)} | ${small(w.photo_decisions)} | ` +
        `${w.change_reports} | ${w.sync_applied} of ${w.sync_runs} |`,
    );
  }
  out('');
  out(
    `**Gate 1, retention:** of ${s.cohort} members who signed up at least 56 days ago and logged a visit one at ` +
      `a time in their first 7 days, ${s.returned} (${pct(s.returned, s.cohort)}) ${s.returned === 1 ? 'was' : 'were'} ` +
      'active again in days 28–55.',
  );
  out('');
  const list =
    s.list_date === null || s.list_n === null
      ? 'no list published'
      : `${s.list_reviewed} of ${s.list_n} (${pct(s.list_reviewed, s.list_n)}), list of ${s.list_date}`;
  out(
    `**Gate 2, content:** ${s.active} members active in the ${WEEKS} weeks: ${ratio(s.reviews, s.active)} reviews ` +
      `and ${ratio(s.photos, s.active)} photos per active member. Museumkaart museums with a visible review: ${list}.`,
  );
  out('');
  const wait = (kind: Wait['kind']) => {
    const w = waits.find((r) => r.kind === kind);
    // The small-count rule of the weekly cells: a median of 1 or 2 decisions would undo their `<3`.
    if (w === undefined || w.n < 3) return `${kind} – (n = ${small(w?.n ?? 0)})`;
    return `${kind} ${(w.median_s / 3600).toFixed(1)} (n = ${w.n})`;
  };
  out(
    `**Gate 3, moderation:** median hours to a decision in the ${WEEKS} weeks: ${wait('notices')}, ` +
      `${wait('appeals')}, ${wait('photos')}, ${wait('change reports')}.`,
  );
  out('');
  out(
    `**Gate 4, resources:** database ${s.db_mib} MiB. R2, Lettermint, originals on disk, memory and CPU come from the ` +
      'dashboards, `du` and `docker stats`.',
  );
  return 0;
};
