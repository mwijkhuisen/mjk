import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPhotos, type PhotosFixture } from '../media/photos.ts';
import type { PassportDb } from '../passport/fixtures.ts';
import { memberWithReview } from '../reviews/fixtures.ts';

// P3c WP1.1 (db/migrations/20261201000001_moderation.sql): the CHECKs of notice and moderation_action, the
// appeal-once index, the blocked_hash foreign key, and what profile_restricted_at hides from mjk_ssr.
// Fixtures are the owner's (mjk_migrator).

const CHECK = '23514';
const UNIQUE = '23505';
const FK = '23503';

let ph: PhotosFixture;
let p: PassportDb;
let userId: string;
beforeAll(async () => {
  ph = await openPhotos();
  p = ph.p;
  userId = (await p.newMember()).id;
}, 120_000);
afterAll(() => ph.close());

/** One statement in a transaction that is always rolled back: 'ok' or its SQLSTATE. */
async function attempt(sql: string, params: unknown[] = []): Promise<string> {
  await p.owner.query('BEGIN');
  try {
    await p.owner.query(sql, params);
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code ?? 'error';
  } finally {
    await p.owner.query('ROLLBACK');
  }
}
const insert = (table: string, row: Record<string, unknown>) => {
  const cols = Object.keys(row);
  return attempt(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
    cols.map((c) => row[c]),
  );
};
const uuid = () => crypto.randomUUID();

describe('notice', () => {
  const notice = (extra: Record<string, unknown> = {}) => ({
    target_kind: 'review',
    target_id: uuid(),
    category: 'defamation',
    explanation: 'Dit is onwaar.',
    notifier_name: 'A. Melder',
    notifier_email: 'melder@example.org',
    good_faith: true,
    locale: 'nl',
    ...extra,
  });
  const appeal = (extra: Record<string, unknown> = {}) =>
    notice({
      target_kind: 'moderation_action',
      category: 'appeal',
      notifier_name: null,
      notifier_email: null,
      good_faith: null,
      ...extra,
    });
  const ins = (row: Record<string, unknown>) => insert('notice', row);

  it('accepts a plain notice and an appeal', async () => {
    expect(await ins(notice())).toBe('ok');
    expect(await ins(appeal())).toBe('ok');
    expect(await ins(appeal({ target_kind: 'notice' }))).toBe('ok');
  });

  it('accepts every target kind and category in its place', async () => {
    for (const target_kind of ['review', 'media', 'profile'])
      for (const category of [
        'copyright',
        'portrait',
        'privacy',
        'defamation',
        'csam',
        'threat',
        'other_illegal',
        'terms',
      ])
        expect(await ins(notice({ target_kind, category })), `${target_kind} ${category}`).toBe('ok');
    expect(await ins(notice({ target_kind: 'user' }))).toBe(CHECK);
    expect(await ins(notice({ category: 'spam' }))).toBe(CHECK);
    expect(await ins(notice({ locale: 'de' }))).toBe(CHECK);
  });

  it('an appeal targets a moderation action or a notice, and only an appeal does', async () => {
    expect(await ins(appeal({ target_kind: 'review' }))).toBe(CHECK);
    expect(await ins(appeal({ target_kind: 'media' }))).toBe(CHECK);
    expect(await ins(notice({ target_kind: 'moderation_action' }))).toBe(CHECK);
    expect(await ins(notice({ target_kind: 'notice' }))).toBe(CHECK);
  });

  it('a notice other than csam needs a name and an email', async () => {
    expect(await ins(notice({ notifier_email: null }))).toBe(CHECK);
    expect(await ins(notice({ notifier_name: null }))).toBe(CHECK);
    expect(await ins(notice({ notifier_name: null, notifier_email: null }))).toBe(CHECK);
  });

  it('a csam notice may be anonymous, or named', async () => {
    expect(await ins(notice({ category: 'csam', notifier_name: null, notifier_email: null }))).toBe('ok');
    expect(await ins(notice({ category: 'csam' }))).toBe('ok');
  });

  it('an appeal carries no notifier', async () => {
    expect(await ins(appeal({ notifier_name: 'A. Melder' }))).toBe(CHECK);
    expect(await ins(appeal({ notifier_email: 'melder@example.org' }))).toBe(CHECK);
  });

  it('good_faith is true for a notice and null for an appeal', async () => {
    expect(await ins(notice({ good_faith: false }))).toBe(CHECK);
    expect(await ins(notice({ good_faith: null }))).toBe(CHECK);
    expect(await ins(appeal({ good_faith: true }))).toBe(CHECK);
    expect(await ins(appeal({ good_faith: false }))).toBe(CHECK);
  });

  it('explanation: 1 to 5,000 code points, no control or bidi character, a newline is allowed', async () => {
    expect(await ins(notice({ explanation: '' }))).toBe(CHECK);
    expect(await ins(notice({ explanation: 'x'.repeat(5000) }))).toBe('ok');
    expect(await ins(notice({ explanation: 'x'.repeat(5001) }))).toBe(CHECK);
    // Code points, not UTF-16 units: 5,000 astral characters pass.
    expect(await ins(notice({ explanation: '\u{1F3A8}'.repeat(5000) }))).toBe('ok');
    expect(await ins(notice({ explanation: 'regel een\nregel twee' }))).toBe('ok');
    for (const bad of ['\u0001', '\u0009', '\u001F', '\u007F', '\u009F', ' ', ' ', '‪', '‮', '⁦', '⁩'])
      expect(await ins(notice({ explanation: `a${bad}b` })), `U+${bad.charCodeAt(0).toString(16)}`).toBe(CHECK);
  });

  it('notifier_name: 1 to 100 code points, and no newline', async () => {
    expect(await ins(notice({ notifier_name: '' }))).toBe(CHECK);
    expect(await ins(notice({ notifier_name: 'x'.repeat(100) }))).toBe('ok');
    expect(await ins(notice({ notifier_name: 'x'.repeat(101) }))).toBe(CHECK);
    expect(await ins(notice({ notifier_name: 'a\nb' }))).toBe(CHECK);
    expect(await ins(notice({ notifier_name: 'a\u0000b' }))).not.toBe('ok');
    expect(await ins(notice({ notifier_name: 'a b' }))).toBe(CHECK);
    expect(await ins(notice({ notifier_name: 'a‮b' }))).toBe(CHECK);
  });

  it('notifier_email: 3 to 254, lower case, one @, no whitespace', async () => {
    expect(await ins(notice({ notifier_email: 'a@b' }))).toBe('ok');
    expect(await ins(notice({ notifier_email: 'ab' }))).toBe(CHECK);
    expect(await ins(notice({ notifier_email: 'Melder@example.org' }))).toBe(CHECK);
    expect(await ins(notice({ notifier_email: 'me lder@example.org' }))).toBe(CHECK);
    expect(await ins(notice({ notifier_email: 'melder@example.org\n' }))).toBe(CHECK);
    expect(await ins(notice({ notifier_email: `${'a'.repeat(242)}@example.org` }))).toBe('ok'); // 254
    expect(await ins(notice({ notifier_email: `${'a'.repeat(243)}@example.org` }))).toBe(CHECK); // 255
  });

  it('a decision matches the kind of notice, and its time and sent time follow', async () => {
    const at = new Date();
    expect(await ins(notice({ decision: 'action_taken', decided_at: at }))).toBe('ok');
    expect(await ins(notice({ decision: 'no_action', decided_at: at, decision_sent_at: at }))).toBe('ok');
    expect(await ins(notice({ decision: 'appeal_granted', decided_at: at }))).toBe(CHECK);
    expect(await ins(notice({ decision: 'appeal_denied', decided_at: at }))).toBe(CHECK);
    expect(await ins(notice({ decision: 'other', decided_at: at }))).toBe(CHECK);
    expect(await ins(appeal({ decision: 'appeal_granted', decided_at: at }))).toBe('ok');
    expect(await ins(appeal({ decision: 'appeal_denied', decided_at: at, decision_sent_at: at }))).toBe('ok');
    expect(await ins(appeal({ decision: 'action_taken', decided_at: at }))).toBe(CHECK);
    expect(await ins(appeal({ decision: 'no_action', decided_at: at }))).toBe(CHECK);
    // decision and decided_at come together.
    expect(await ins(notice({ decision: 'action_taken' }))).toBe(CHECK);
    expect(await ins(notice({ decided_at: at }))).toBe(CHECK);
    // A decision is sent only once it is made.
    expect(await ins(notice({ decision_sent_at: at }))).toBe(CHECK);
    // The acknowledgement has no precondition.
    expect(await ins(notice({ ack_sent_at: at }))).toBe('ok');
  });

  it('an appeal is made once per target (23505), a notice as often as it comes', async () => {
    const target = uuid();
    await p.owner.query('BEGIN');
    try {
      const row = appeal({ target_id: target });
      const cols = Object.keys(row);
      const sql = `INSERT INTO notice (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`;
      const vals = cols.map((c) => (row as Record<string, unknown>)[c]);
      await p.owner.query(sql, vals);
      await p.owner.query('SAVEPOINT s');
      await expect(p.owner.query(sql, vals)).rejects.toMatchObject({ code: UNIQUE, constraint: 'notice_appeal_once' });
      await p.owner.query('ROLLBACK TO s');
      // The same target id under another kind is another appeal.
      const other = appeal({ target_id: target, target_kind: 'notice' });
      const ocols = Object.keys(other);
      await p.owner.query(
        `INSERT INTO notice (${ocols.join(', ')}) VALUES (${ocols.map((_, i) => `$${i + 1}`).join(', ')})`,
        ocols.map((c) => (other as Record<string, unknown>)[c]),
      );
      // Notices of one target are many.
      const n = notice({ target_id: target });
      const ncols = Object.keys(n);
      const nsql = `INSERT INTO notice (${ncols.join(', ')}) VALUES (${ncols.map((_, i) => `$${i + 1}`).join(', ')})`;
      const nvals = ncols.map((c) => (n as Record<string, unknown>)[c]);
      await p.owner.query(nsql, nvals);
      await p.owner.query(nsql, nvals);
    } finally {
      await p.owner.query('ROLLBACK');
    }
  });

  it('target_id has no foreign key: the target may be gone', async () => {
    const r = await p.owner.query("SELECT 1 FROM pg_constraint WHERE conrelid = 'notice'::regclass AND contype = 'f'");
    expect(r.rowCount).toBe(0);
  });
});

describe('moderation_action', () => {
  const act = (extra: Record<string, unknown> = {}) => ({
    target_kind: 'review',
    target_id: uuid(),
    type: 'remove',
    ground_kind: 'terms',
    ground_ref: 'insult',
    facts: 'De tekst bevat een scheldwoord.',
    ...extra,
  });
  const ins = (row: Record<string, unknown>) => insert('moderation_action', row);

  it('accepts a removal with its statement of reasons', async () => {
    expect(await ins(act())).toBe('ok');
    expect(await ins(act({ removed_text: 'de verwijderde tekst' }))).toBe('ok');
    expect(await ins(act({ affected_user_id: userId, actor_id: userId }))).toBe('ok');
  });

  it('the type must fit the target', async () => {
    const plain = { ground_kind: null, ground_ref: null, facts: null };
    const sor = { ground_kind: 'law', ground_ref: 'copyright', facts: 'f' };
    const table: [string, string, boolean][] = [
      ['review', 'remove', true],
      ['review', 'restore', false],
      ['review', 'approve', false],
      ['review', 'reject', true],
      ['review', 'ban', true],
      ['media', 'approve', false],
      ['media', 'reject', true],
      ['media', 'remove', true],
      ['media', 'restore', false],
      ['media', 'restrict', true],
      ['profile', 'restrict', true],
      ['profile', 'restore', false],
      ['profile', 'remove', true],
      ['profile', 'ban', true],
      ['user', 'ban', true],
      ['user', 'unban', false],
      ['user', 'restrict', true],
      ['user', 'remove', true],
      ['user', 'restore', false],
    ];
    const allowed = new Set([
      'review remove',
      'review restore',
      'media approve',
      'media reject',
      'media remove',
      'profile restrict',
      'profile restore',
      'user ban',
      'user unban',
    ]);
    for (const [target_kind, type, needsSor] of table)
      expect(
        await ins({ target_kind, type, target_id: uuid(), ...(needsSor ? sor : plain) }),
        `${target_kind} ${type}`,
      ).toBe(allowed.has(`${target_kind} ${type}`) ? 'ok' : CHECK);
    expect(await ins(act({ type: 'delete' }))).toBe(CHECK);
    expect(await ins(act({ target_kind: 'museum' }))).toBe(CHECK);
  });

  it('reject, remove, restrict and ban need a ground and facts', async () => {
    const cases: [string, string][] = [
      ['media', 'reject'],
      ['review', 'remove'],
      ['profile', 'restrict'],
      ['user', 'ban'],
    ];
    for (const [target_kind, type] of cases) {
      const base = { target_kind, type };
      expect(await ins(act(base)), `${type} full`).toBe('ok');
      expect(await ins(act({ ...base, ground_kind: null })), `${type} no kind`).toBe(CHECK);
      expect(await ins(act({ ...base, ground_ref: null })), `${type} no ref`).toBe(CHECK);
      expect(await ins(act({ ...base, facts: null })), `${type} no facts`).toBe(CHECK);
      // An automated action may leave the facts out, never the ground.
      expect(await ins(act({ ...base, facts: null, automated: true })), `${type} automated`).toBe('ok');
      expect(await ins(act({ ...base, ground_kind: null, facts: null, automated: true }))).toBe(CHECK);
    }
  });

  it('every other type carries no ground, facts, removed text or end', async () => {
    const quiet = { target_kind: 'review', type: 'restore', ground_kind: null, ground_ref: null, facts: null };
    expect(await ins(act(quiet))).toBe('ok');
    expect(await ins(act({ ...quiet, ground_kind: 'law' }))).toBe(CHECK);
    expect(await ins(act({ ...quiet, ground_ref: 'insult' }))).toBe(CHECK);
    expect(await ins(act({ ...quiet, facts: 'f' }))).toBe(CHECK);
    expect(await ins(act({ ...quiet, removed_text: 't' }))).toBe(CHECK);
    expect(await ins(act({ ...quiet, until: new Date() }))).toBe(CHECK);
    const unban = { target_kind: 'user', type: 'unban', ground_kind: null, ground_ref: null, facts: null };
    expect(await ins(act(unban))).toBe('ok');
    expect(await ins(act({ ...unban, facts: 'f' }))).toBe(CHECK);
    const approve = { target_kind: 'media', type: 'approve', ground_kind: null, ground_ref: null, facts: null };
    expect(await ins(act(approve))).toBe('ok');
    expect(await ins(act({ ...approve, ground_kind: 'terms' }))).toBe(CHECK);
  });

  it('until is only for a ban', async () => {
    const at = new Date(Date.now() + 86_400_000);
    expect(await ins(act({ target_kind: 'user', type: 'ban', until: at }))).toBe('ok');
    expect(await ins(act({ target_kind: 'user', type: 'ban' }))).toBe('ok');
    expect(await ins(act({ until: at }))).toBe(CHECK);
    expect(await ins(act({ target_kind: 'profile', type: 'restrict', until: at }))).toBe(CHECK);
  });

  it('removed_text is only the text of a removed review', async () => {
    expect(await ins(act({ removed_text: 'tekst' }))).toBe('ok');
    expect(await ins(act({ target_kind: 'media', type: 'remove', removed_text: 'tekst' }))).toBe(CHECK);
    expect(await ins(act({ target_kind: 'media', type: 'reject', removed_text: 'tekst' }))).toBe(CHECK);
    expect(await ins(act({ target_kind: 'user', type: 'ban', removed_text: 'tekst' }))).toBe(CHECK);
    expect(await ins(act({ removed_text: '' }))).toBe(CHECK);
    expect(await ins(act({ removed_text: 'x'.repeat(5000) }))).toBe('ok');
    expect(await ins(act({ removed_text: 'x'.repeat(5001) }))).toBe(CHECK);
    expect(await ins(act({ removed_text: 'a\nb' }))).toBe('ok');
    expect(await ins(act({ removed_text: 'a‮b' }))).toBe(CHECK);
  });

  it('facts: 1 to 2,000 code points with the review-body rule', async () => {
    expect(await ins(act({ facts: '' }))).toBe(CHECK);
    expect(await ins(act({ facts: 'x'.repeat(2000) }))).toBe('ok');
    expect(await ins(act({ facts: 'x'.repeat(2001) }))).toBe(CHECK);
    expect(await ins(act({ facts: 'a\nb' }))).toBe('ok');
    expect(await ins(act({ facts: 'a\u0001b' }))).toBe(CHECK);
    expect(await ins(act({ facts: 'a⁦b' }))).toBe(CHECK);
  });

  it('the ground is a law or the terms, and a fixed code', async () => {
    expect(await ins(act({ ground_kind: 'law' }))).toBe('ok');
    expect(await ins(act({ ground_kind: 'policy' }))).toBe(CHECK);
    for (const bad of ['', 'Insult', 'in-sult', 'insult1', 'x'.repeat(41)])
      expect(await ins(act({ ground_ref: bad })), bad).toBe(CHECK);
    expect(await ins(act({ ground_ref: 'x'.repeat(40) }))).toBe('ok');
  });

  it('the member and the actor are set null when the account goes; a notice that is deleted too', async () => {
    const u = await p.newMember();
    const a = await p.newMember();
    const n = await p.owner.query<{ id: string }>(
      `INSERT INTO notice (target_kind, target_id, category, explanation, notifier_name, notifier_email, good_faith, locale)
       VALUES ('review', gen_random_uuid(), 'terms', 'x', 'n', 'n@example.org', true, 'nl') RETURNING id`,
    );
    const noticeId = (n.rows[0] as { id: string }).id;
    const r = await p.owner.query<{ id: string }>(
      `INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type, ground_kind, ground_ref, facts,
         actor_id, notice_id)
       VALUES ('review', gen_random_uuid(), $1, 'remove', 'terms', 'insult', 'f', $2, $3) RETURNING id`,
      [u.id, a.id, noticeId],
    );
    const id = (r.rows[0] as { id: string }).id;
    await p.owner.query('DELETE FROM app_user WHERE id = ANY($1)', [[u.id, a.id]]);
    await p.owner.query('DELETE FROM notice WHERE id = $1', [noticeId]);
    const after = await p.owner.query(
      'SELECT affected_user_id, actor_id, notice_id FROM moderation_action WHERE id = $1',
      [id],
    );
    expect(after.rows[0]).toEqual({ affected_user_id: null, actor_id: null, notice_id: null });
  });
});

describe('blocked_hash.moderation_action_id', () => {
  it('refuses an unknown action, accepts a known one and sets null when it goes', async () => {
    const sha = (n: number) => Buffer.alloc(32, n);
    expect(
      await insert('blocked_hash', { sha256: sha(1), reason: 'removed_photo', moderation_action_id: uuid() }),
    ).toBe(FK);
    expect(await insert('blocked_hash', { sha256: sha(2), reason: 'removed_photo', moderation_action_id: null })).toBe(
      'ok',
    );
    const a = await p.owner.query<{ id: string }>(
      `INSERT INTO moderation_action (target_kind, target_id, type, ground_kind, ground_ref, facts)
       VALUES ('media', gen_random_uuid(), 'reject', 'terms', 'portrait', 'f') RETURNING id`,
    );
    const id = (a.rows[0] as { id: string }).id;
    await p.owner.query("INSERT INTO blocked_hash (sha256, reason, moderation_action_id) VALUES ($1, 'x', $2)", [
      sha(3),
      id,
    ]);
    await p.owner.query('DELETE FROM moderation_action WHERE id = $1', [id]);
    const r = await p.owner.query('SELECT moderation_action_id FROM blocked_hash WHERE sha256 = $1', [sha(3)]);
    expect(r.rows[0]).toEqual({ moderation_action_id: null });
    const c = await p.owner.query(
      "SELECT convalidated FROM pg_constraint WHERE conname = 'blocked_hash_moderation_action_fkey'",
    );
    expect(c.rows[0]).toEqual({ convalidated: true });
  });
});

describe('profile_restricted_at, as mjk_ssr', () => {
  type Row = Record<string, unknown>;
  const ssr = async (sql: string, params: unknown[] = []): Promise<Row[]> =>
    (await p.pools.ssr.query(sql, params)).rows;
  let handle: string;
  let reviewId: string;
  let photoId: string;
  let userId2: string;
  let museum2: string;

  beforeAll(async () => {
    museum2 = (await p.visible(1)).id;
    const m = await memberWithReview(p, museum2, { body: 'Een mooi museum.' });
    handle = m.handle;
    userId2 = m.userId;
    reviewId = m.reviewId;
    await p.owner.query(
      'UPDATE app_user SET settings = \'{"visits_visibility":"public","wishlist_visibility":"public"}\'::jsonb WHERE id = $1',
      [userId2],
    );
    // The visit is older than the 24 hours the log waits, and the wishlist holds another museum.
    await p.owner.query("UPDATE visit SET created_at = now() - interval '3 days' WHERE user_id = $1", [userId2]);
    await p.addWishlist(userId2, (await p.visible(2)).id);
    photoId = (await ph.photo({ userId: userId2, museumId: museum2, reviewId, state: 'approved' })).id;
  });

  const setRestricted = (on: boolean) =>
    p.owner.query(`UPDATE app_user SET profile_restricted_at = ${on ? 'now()' : 'NULL'} WHERE id = $1`, [userId2]);

  const profile = () => ssr('SELECT handle FROM pub_profile WHERE handle = $1', [handle]);
  const visitLog = () => ssr('SELECT * FROM public.pub_visit_log($1)', [handle]);
  const wishlist = () => ssr('SELECT * FROM public.pub_wishlist_of($1)', [handle]);
  const byUser = () => ssr('SELECT * FROM public.pub_reviews_of_user($1, NULL, 50)', [handle]);
  const review = () => ssr('SELECT * FROM public.pub_review($1)', [reviewId]);
  const ofMuseum = () => ssr('SELECT * FROM public.pub_reviews_of_museum($1, NULL, 50)', [museum2]);
  const media = () => ssr('SELECT id, author_handle FROM pub_media WHERE id = $1', [photoId]);

  it('a member who is not restricted shows everywhere', async () => {
    expect(await profile()).toHaveLength(1);
    expect(await visitLog()).toHaveLength(1);
    expect(await wishlist()).toHaveLength(1);
    expect(await byUser()).toHaveLength(1);
    expect(await review()).toMatchObject([{ author_handle: handle, author_active: true }]);
    expect(await ofMuseum()).toMatchObject([{ author_handle: handle, author_active: true }]);
    for (const rows of [await review(), await ofMuseum()])
      expect(rows[0]?.author_display_name).toEqual(expect.any(String));
    expect(await media()).toMatchObject([{ author_handle: handle }]);
  });

  it('a restricted profile is gone from the profile, the log, the wishlist and the review list of the member', async () => {
    await setRestricted(true);
    try {
      expect(await profile()).toEqual([]);
      expect(await visitLog()).toEqual([]);
      expect(await wishlist()).toEqual([]);
      expect(await byUser()).toEqual([]);
    } finally {
      await setRestricted(false);
    }
  });

  it('the review and the photo stay, without the handle or the display name', async () => {
    await setRestricted(true);
    try {
      for (const rows of [await review(), await ofMuseum()]) {
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          id: reviewId,
          author_handle: null,
          author_display_name: null,
          author_active: false,
          body: 'Een mooi museum.',
        });
      }
      expect(await media()).toEqual([{ id: photoId, author_handle: null }]);
    } finally {
      await setRestricted(false);
    }
  });

  it('clearing the column restores everything', async () => {
    await setRestricted(true);
    await setRestricted(false);
    expect(await profile()).toHaveLength(1);
    expect(await visitLog()).toHaveLength(1);
    expect(await wishlist()).toHaveLength(1);
    expect(await byUser()).toHaveLength(1);
    expect(await review()).toMatchObject([{ author_handle: handle, author_active: true }]);
    expect(await ofMuseum()).toMatchObject([{ author_handle: handle, author_active: true }]);
    expect(await media()).toMatchObject([{ author_handle: handle }]);
  });

  it('a banned member behaves as before: no profile, the review without a handle', async () => {
    await p.owner.query("UPDATE app_user SET status = 'banned' WHERE id = $1", [userId2]);
    try {
      expect(await profile()).toEqual([]);
      expect(await review()).toMatchObject([{ author_handle: null, author_active: false }]);
      expect((await review())[0]?.author_display_name).toEqual(expect.any(String));
      expect(await media()).toEqual([{ id: photoId, author_handle: null }]);
    } finally {
      await p.owner.query("UPDATE app_user SET status = 'active' WHERE id = $1", [userId2]);
    }
  });
});
