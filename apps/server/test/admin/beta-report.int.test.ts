import { TERMS_VERSION } from '@mjk/contracts';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type Harness, openHarness } from './harness.ts';

// `admin beta report` (P4 Q3, #87): the aggregates of #24's gate questions, read-only, as mjk_api. The rows
// are inserted backdated by the superuser (the clock stand-in of test/auth/fixtures.ts); the report's own
// week buckets follow the real clock, so the weekly table is checked by its sums and its non-zero cells, and
// the Monday 00:00 (Europe/Amsterdam) boundary of this week by two rows a minute either side of it.

let h: Harness;
let su: pg.Client;
let out: string[];
let code: number;
let err: string[];
let auditBefore: number;
/** The ISO week labels a minute before and after this week's Monday 00:00 in Amsterdam. */
let boundary: { before: string; after: string };
const secrets: string[] = [];

const t0 = Date.now();
/** `days` before the test's start, then `hours` later. */
const at = (days: number, hours = 0) => new Date(t0 - days * 86_400_000 + hours * 3_600_000).toISOString();

let seq = 0;
async function member(signedUp: string, role = 'user', status = 'active'): Promise<string> {
  seq += 1;
  const email = `beta.member${seq}@example.org`;
  const handle = `beta_member_${seq}`;
  secrets.push(email, handle);
  const r = await su.query<{ id: string }>(
    `INSERT INTO app_user (email, email_verified_at, handle, display_name, role, status, age_confirmed_at,
       terms_version, terms_accepted_at, deletion_choice, deleted_at, created_at)
     VALUES ($1, $3, $2, 'Member', $4, $5::text, $3, $6, $3,
       CASE WHEN $5::text = 'deleted' THEN 'all' END, CASE WHEN $5::text = 'deleted' THEN now() END, $3)
     RETURNING id`,
    [email, handle, signedUp, role, status, TERMS_VERSION],
  );
  return r.rows[0]?.id as string;
}

async function visit(user: string, museum: string, created: string, source = 'manual'): Promise<string> {
  const r = await su.query<{ id: string }>(
    'INSERT INTO visit (user_id, museum_id, source, created_at) VALUES ($1, $2, $3, $4) RETURNING id',
    [user, museum, source, created],
  );
  return r.rows[0]?.id as string;
}

async function review(user: string, museum: string, visitId: string, created: string, edited: string | null = null) {
  const r = await su.query<{ id: string }>(
    `INSERT INTO review (user_id, museum_id, visit_id, rating, created_at, edited_at)
     VALUES ($1, $2, $3, 3, $4, $5) RETURNING id`,
    [user, museum, visitId, created, edited],
  );
  return r.rows[0]?.id as string;
}

async function photo(user: string, museum: string, review: string, state: string, created: string): Promise<string> {
  seq += 1;
  const r = await su.query<{ id: string }>(
    `INSERT INTO media (id, user_id, museum_id, review_id, type, state, declared_size, chunk_count, sha256, width,
       height, public_key, consents_at, created_at)
     VALUES (uuidv7($5::timestamptz - now()), $1, $2, $3, 'image/jpeg', $4, 1000, 1, decode(repeat('ab', 32), 'hex'),
       10, 10, lpad(to_hex($6::int), 32, '0'), $5, $5)
     RETURNING id`,
    [user, museum, review, state, created, seq],
  );
  return r.rows[0]?.id as string;
}

async function decide(target: string, type: 'approve' | 'reject', created: string) {
  await su.query(
    `INSERT INTO moderation_action (target_kind, target_id, type, ground_kind, ground_ref, facts, created_at)
     VALUES ('media', $1, $2::text, CASE WHEN $2::text = 'reject' THEN 'terms' END,
       CASE WHEN $2::text = 'reject' THEN 'terms_photo' END, CASE WHEN $2::text = 'reject' THEN 'Beta facts' END, $3)`,
    [target, type, created],
  );
}

async function notice(target: string, received: string, decided: string | null) {
  await su.query(
    `INSERT INTO notice (target_kind, target_id, category, explanation, notifier_name, notifier_email, good_faith,
       locale, received_at, decision, decided_at)
     VALUES ('review', $1, 'terms', 'Beta notice text', 'Beta Notifier', 'beta.notifier@example.org', true, 'nl', $2,
       CASE WHEN $3::timestamptz IS NULL THEN NULL ELSE 'no_action' END, $3)`,
    [target, received, decided],
  );
}

async function wish(user: string, museum: string, created: string) {
  await su.query('INSERT INTO wishlist (user_id, museum_id, created_at) VALUES ($1, $2, $3)', [user, museum, created]);
}

beforeAll(async () => {
  h = await openHarness();
  su = new pg.Client({ connectionString: h.db.urls.admin });
  await su.connect();
  const [m1, m2, m3] = (await h.seed([
    { slug: 'beta-een', name: 'Betamuseum Een' },
    { slug: 'beta-twee', name: 'Betamuseum Twee' },
    { slug: 'beta-drie', name: 'Betamuseum Drie', hidden: true },
  ])) as [string, string, string];
  secrets.push(
    'Betamuseum',
    'Beta notice text',
    'Beta Notifier',
    'beta.notifier@example.org',
    'Beta review body',
    'Beta appeal text',
    'Beta facts',
    'https://example.org',
    'https://example.com',
  );

  // Gate 1: A and B logged a visit in their first week, 60 days ago; only A is active again in days 28-55.
  const a = await member(at(60));
  const aVisit = await visit(a, m1, at(58));
  await visit(a, m2, at(20));
  const b = await member(at(60));
  await visit(b, m1, at(57));
  const bVisit = await visit(b, m2, at(0, -1)); // day 60: after the window
  const c = await member(at(60));
  await visit(c, m1, at(50)); // first visit on day 10: not in the cohort
  const d = await member(at(40));
  await visit(d, m1, at(39)); // signed up 40 days ago: not eligible yet
  const e = await member(at(60));
  await visit(e, m1, at(59), 'import'); // an import is activity, not a visit logged on the site
  const f = await member(at(60));
  await visit(f, m1, at(60, 1), 'bulk'); // the sign-up's "already visited" tick is an earlier visit too
  await visit(f, m2, at(20));

  // Members who return through one kind of activity alone: a wishlist add, a review written, a review edited and
  // a photo (rejected, still present: a photo counts in any state). Each signed up 60 days ago with a visit on day 2.
  const w = await member(at(60));
  await visit(w, m1, at(58));
  await wish(w, m2, at(20));
  const r = await member(at(60));
  await review(r, m1, await visit(r, m1, at(58)), at(20));
  const ed = await member(at(60));
  await review(ed, m1, await visit(ed, m1, at(58)), at(57), at(20));
  const p = await member(at(60));
  const pReview = await review(p, m1, await visit(p, m1, at(58)), at(57));
  await photo(p, m1, pReview, 'rejected', at(20));

  // Before the period (it starts at most 84 days ago): an import-only member with a review and a photo, and a
  // decided notice. None of it may show in the weeks or the gates.
  const o = await member(at(100));
  const oReview = await review(o, m1, await visit(o, m1, at(100), 'import'), at(99));
  await photo(o, m1, oReview, 'approved', at(99));
  await notice(oReview, at(100), at(100, 2));
  for (const [role, status] of [
    ['admin', 'active'],
    ['user', 'deleted'],
  ] as const) {
    const x = await member(at(60), role, status); // staff and accounts awaiting erasure are left out
    await visit(x, m1, at(59));
    await visit(x, m2, at(30));
  }

  // Reviews: A's is visible on m1, B's on m2 was removed; m3 (hidden) has none.
  const ar = await su.query<{ id: string }>(
    `INSERT INTO review (user_id, museum_id, visit_id, rating, body, created_at)
     VALUES ($1, $2, $3, 4, 'Beta review body', $4) RETURNING id`,
    [a, m1, aVisit, at(31)],
  );
  const aReview = ar.rows[0]?.id as string;
  const br = await su.query<{ id: string }>(
    `INSERT INTO review (user_id, museum_id, visit_id, rating, state, created_at)
     VALUES ($1, $2, $3, 2, 'removed', $4) RETURNING id`,
    [b, m2, bVisit, at(0, -0.5)],
  );
  expect(br.rowCount).toBe(1);

  // Photos: P1 approved after 2 h (a second approval later is the same decision); P2 rejected after 4 h and its
  // row already deleted; one waiting and one rejected row still present.
  const p1 = await photo(a, m1, aReview, 'approved', at(30, -2));
  await decide(p1, 'approve', at(30));
  await decide(p1, 'approve', at(30, 3));
  const p2 = (await su.query<{ id: string }>(`SELECT uuidv7($1::timestamptz - now()) AS id`, [at(30, -4)])).rows[0]
    ?.id as string;
  await decide(p2, 'reject', at(30));
  await photo(a, m1, aReview, 'pending_review', at(20));
  await photo(a, m1, aReview, 'rejected', at(20));

  // Notices: three in one week, decided after 5, 10 and 15 h; one alone in another week. One appeal, open.
  await notice(aReview, at(35), at(35, 5));
  await notice(aReview, at(35), at(35, 10));
  await notice(aReview, at(35), at(35, 15));
  await notice(aReview, at(56), null);
  await su.query(
    `INSERT INTO notice (target_kind, target_id, category, explanation, locale, received_at)
     VALUES ('notice', uuidv7(), 'appeal', 'Beta appeal text', 'nl', $1)`,
    [at(34)],
  );

  // Change reports: one applied after 6 h; a superseded one was never decided by anyone.
  await su.query(
    `INSERT INTO museum_change (museum_id, field, new, origin, state, created_at, decided_at)
     VALUES ($1, 'website', '"https://example.org"', 'report', 'applied', $2, $3),
            ($1, 'website', '"https://example.com"', 'report', 'superseded', $2, $4)`,
    [m1, at(10), at(10, 6), at(10, 1)],
  );

  // One week with an applied and a refused sync run.
  await su.query(
    `INSERT INTO museum_sync_run (mode, started_at, outcome, code)
     VALUES ('sync', $1, 'applied', NULL), ('sync', $1, 'refused', 'mass_change')`,
    [at(21)],
  );
  // Two refused runs a minute either side of this week's Monday 00:00 in Amsterdam (Sunday 22:00 or 23:00 UTC).
  const edge = await su.query<{ before: string; after: string }>(
    `WITH b AS (SELECT date_trunc('week', now() AT TIME ZONE 'Europe/Amsterdam') AT TIME ZONE 'Europe/Amsterdam' AS b),
     run AS (INSERT INTO museum_sync_run (mode, started_at, outcome, code)
       SELECT 'sync', b + d * interval '1 minute', 'refused', 'mass_change' FROM b, (VALUES (-1), (1)) AS v (d))
     SELECT to_char((b - interval '1 minute') AT TIME ZONE 'Europe/Amsterdam', 'IYYY-"W"IW') AS before,
       to_char((b + interval '1 minute') AT TIME ZONE 'Europe/Amsterdam', 'IYYY-"W"IW') AS after FROM b`,
  );
  boundary = edge.rows[0] as { before: string; after: string };

  // The Museumkaart list of three museums, the hidden one included (the N the site shows).
  const lv = await su.query<{ id: string }>(
    `INSERT INTO mk_list_version (published_on) VALUES ('2026-11-01') RETURNING id`,
  );
  for (const m of [m1, m2, m3]) {
    await su.query('INSERT INTO mk_list_member (list_version_id, museum_id) VALUES ($1, $2)', [lv.rows[0]?.id, m]);
  }

  auditBefore = (await su.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_log')).rows[0]?.n as number;
  ({ code, out, err } = await h.admin('beta', 'report'));
});

afterAll(async () => {
  await su?.end();
  await h?.close();
});

/** The weekly table as cells by header name. */
function table(): Record<string, string>[] {
  const header = out.find((l) => l.startsWith('| Week |'));
  expect(header).toBeDefined();
  const cells = (l: string) =>
    l
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
  const names = cells(header as string);
  return out
    .filter((l) => /^\| \d{4}-W\d{2}/.test(l))
    .map((l) => Object.fromEntries(cells(l).map((c, i) => [names[i] as string, c])));
}

const sum = (rows: Record<string, string>[], col: string) => rows.reduce((s, r) => s + Number(r[col]), 0);
const nonZero = (rows: Record<string, string>[], col: string) =>
  rows
    .map((r) => r[col])
    .filter((c) => c !== '0' && c !== '0 of 0')
    .sort();

it('prints the twelve weeks, the current one marked, with exact sums and small moderation counts as <3', () => {
  expect({ code, err }).toEqual({ code: 0, err: [] });
  const rows = table();
  expect(rows).toHaveLength(12);
  expect(rows[11]?.Week).toMatch(/so far/);
  expect(sum(rows, 'New members')).toBe(10);
  expect(sum(rows, 'Visits')).toBe(11);
  expect(sum(rows, 'Earlier visits')).toBe(2);
  expect(sum(rows, 'Reviews')).toBe(5);
  expect(sum(rows, 'Photos')).toBe(2);
  expect(sum(rows, 'Change reports')).toBe(2);
  expect(nonZero(rows, 'Notices')).toEqual(['3', '<3']);
  expect(nonZero(rows, 'Appeals')).toEqual(['<3']);
  expect(nonZero(rows, 'Photo decisions')).toEqual(['<3']);
  expect(nonZero(rows, 'Sync runs applied')).toEqual(['0 of 1', '0 of 1', '1 of 2']);
});

it('cuts the weeks at Monday 00:00 in Europe/Amsterdam', () => {
  const rows = table();
  expect([rows[10]?.Week, rows[10]?.['Sync runs applied']]).toEqual([boundary.before, '0 of 1']);
  expect([rows[11]?.Week, rows[11]?.['Sync runs applied']]).toEqual([`${boundary.after} (so far)`, '0 of 1']);
});

it('answers gates 1 to 4 with the owner definitions', () => {
  expect(out).toContain(
    '**Gate 1, retention:** of 6 members who signed up at least 56 days ago and logged a visit one at a time in their first 7 days, 5 (83 %) were active again in days 28–55.',
  );
  expect(out).toContain(
    '**Gate 2, content:** 10 members active in the 12 weeks: 0.5 reviews and 0.2 photos per active member. Museumkaart museums with a visible review: 1 of 3 (33 %), list of 2026-11-01.',
  );
  expect(out).toContain(
    '**Gate 3, moderation:** median hours to a decision in the 12 weeks: notices 10.0 (n = 3), appeals – (n = 0), photos – (n = <3), change reports – (n = <3).',
  );
  expect(out.find((l) => l.startsWith('**Gate 4, resources:**'))).toMatch(
    /^\*\*Gate 4, resources:\*\* database \d+ MiB\. /,
  );
});

it('prints no id, handle, address, museum name, URL or member text, and writes nothing', async () => {
  const text = out.join('\n');
  for (const s of secrets) expect(text).not.toContain(s);
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  const after = (await su.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_log')).rows[0]?.n;
  expect(after).toBe(auditBefore);
});

it('takes no argument', async () => {
  expect((await h.admin('beta', 'report', 'x')).code).toBe(64);
});
