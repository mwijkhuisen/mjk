import { ActionRequest } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSession } from '../../src/auth/session.ts';
import { type ActionOutcome, type Actor, takeAction } from '../../src/moderation/actions.ts';
import { openPhotos, type PhotosFixture } from '../media/photos.ts';
import type { PassportDb } from '../passport/fixtures.ts';
import { memberWithReview } from '../reviews/fixtures.ts';

// P3c WP1.4: the moderation core, as mjk_api with the real grants, every target and type, every refusal (each
// leaving every table as it was), the jobs it queues, the trust rule, the staff rules, a race, and the restricted
// profile end to end as mjk_ssr. Fixtures are the owner's (mjk_migrator) or the superuser's.

let ph: PhotosFixture;
let p: PassportDb;
let museumId: string;
let mod: Actor;
let admin: Actor;

beforeAll(async () => {
  ph = await openPhotos();
  p = ph.p;
  museumId = (await p.visible(3)).id;
  mod = { id: (await p.newUser({ role: 'moderator' })).id, role: 'moderator' };
  admin = { id: (await p.newUser({ role: 'admin' })).id, role: 'admin' };
}, 180_000);
afterAll(() => ph?.close());

const TERMS = { ground_kind: 'terms', ground_ref: 'spam', facts: 'Reclame voor een webwinkel.' } as const;
const LAW = { ground_kind: 'law', ground_ref: 'copyright', facts: 'Een foto van een ander.' } as const;

/** One takeAction in its own transaction, as mjk_api, with a request the contract parsed. */
const act = (actor: Actor, req: Record<string, unknown>, noticeId?: string): Promise<ActionOutcome> =>
  p.db
    .transaction()
    .execute((trx) =>
      takeAction(trx, actor, { ...ActionRequest.parse(req), ...(noticeId === undefined ? {} : { noticeId }) }),
    );
const ok = async (actor: Actor, req: Record<string, unknown>, noticeId?: string) => {
  const r = await act(actor, req, noticeId);
  if (!r.ok) throw new Error(`refused: ${r.refusal}`);
  return r;
};

const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> =>
  (await p.owner.query(sql, params)).rows[0] as T;
const count = async (sql: string, params: unknown[] = []): Promise<number> =>
  Number((await one<{ n: string }>(sql, params)).n);
const mailJobs = (actionId: string) =>
  count(`SELECT count(*) AS n FROM job WHERE kind = 'mail_moderation' AND payload = $1::jsonb`, [
    JSON.stringify({ mail: 'sor', id: actionId }),
  ]);
const allMailJobs = () => count(`SELECT count(*) AS n FROM job WHERE kind = 'mail_moderation'`);
const deleteJobs = (mediaId: string) =>
  count(`SELECT count(*) AS n FROM job WHERE kind = 'media_delete' AND payload->>'media_id' = $1`, [mediaId]);
const statsQueued = () => count(`SELECT count(*) AS n FROM job WHERE kind = 'stats_recompute' AND state = 'queued'`);
const user = (id: string) =>
  one<{
    status: string;
    banned_until: Date | null;
    ban_reason: string | null;
    trusted_at: Date | null;
    trust_hold_at: Date | null;
  }>(
    'SELECT status, banned_until, ban_reason, trusted_at, trust_hold_at, profile_restricted_at FROM app_user WHERE id = $1',
    [id],
  );
const mediaState = async (id: string) =>
  (await one<{ state: string } | undefined>('SELECT state FROM media WHERE id = $1', [id]))?.state;
const reviewOf = (id: string) => one<{ state: string }>('SELECT state FROM review WHERE id = $1', [id]);
const trusted = async (userId: string) => {
  await p.owner.query('UPDATE app_user SET trusted_at = now() WHERE id = $1', [userId]);
  return userId;
};

/** Every public table, each as one hash of its rows (the superuser reads them all). */
async function snapshot(): Promise<Record<string, string>> {
  const tables = await p.admin.query<{ t: string }>(
    "SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
  );
  const out: Record<string, string> = {};
  for (const { t } of tables.rows) {
    const r = await p.admin.query<{ h: string }>(
      `SELECT md5(coalesce(string_agg(x::text, ',' ORDER BY x::text), '')) AS h FROM public.${JSON.stringify(t)} x`,
    );
    out[t] = r.rows[0]?.h as string;
  }
  return out;
}

/** The request is refused with `refusal` and no table changed. */
async function refused(actor: Actor, req: Record<string, unknown>, refusal: string): Promise<void> {
  const before = await snapshot();
  expect(await act(actor, req)).toEqual({ ok: false, refusal });
  expect(await snapshot()).toEqual(before);
}

const reviewWithPhotos = async (body: string | null = 'Een mooi museum.') => {
  const m = await memberWithReview(p, museumId, { body });
  const live = await ph.photo({ userId: m.userId, museumId, reviewId: m.reviewId, state: 'approved' });
  const pending = await ph.photo({ userId: m.userId, museumId, reviewId: m.reviewId, state: 'pending_review' });
  const failed = await ph.photo({ userId: m.userId, museumId, reviewId: m.reviewId, state: 'failed' });
  return { ...m, photos: { live: live.id, pending: pending.id, failed: failed.id } };
};
const photoOf = async (state: 'approved' | 'pending_review') => {
  const m = await memberWithReview(p, museumId);
  const { id } = await ph.photo({ userId: m.userId, museumId, reviewId: m.reviewId, state });
  return { ...m, mediaId: id };
};

describe('reviews', () => {
  it('a removal copies the body, removes the live photos with one media_delete each, queues stats and the SoR', async () => {
    const r = await reviewWithPhotos();
    await trusted(r.userId);
    await p.owner.query(`DELETE FROM job WHERE kind = 'stats_recompute'`);
    const notice = await one<{ id: string }>(
      `INSERT INTO notice (target_kind, target_id, category, explanation, notifier_name, notifier_email, good_faith,
         locale) VALUES ('review', $1, 'terms', 'Reclame.', 'A. Melder', 'melder@example.org', true, 'nl') RETURNING id`,
      [r.reviewId],
    );
    const res = await ok(mod, { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS }, notice.id);
    expect(res.sameFile).toEqual([]);
    expect(res.action).toEqual({
      id: expect.any(String),
      target_kind: 'review',
      target_id: r.reviewId,
      affected_user_id: r.userId,
      type: 'remove',
      ground_kind: 'terms',
      ground_ref: 'spam',
      facts: TERMS.facts,
      removed_text: 'Een mooi museum.',
      automated: false,
      until: null,
      actor_id: mod.id,
      notice_id: notice.id,
      sor_sent_at: null,
      created_at: expect.any(Date),
    });
    expect((await reviewOf(r.reviewId)).state).toBe('removed');
    expect(await mediaState(r.photos.live)).toBe('removed');
    expect(await mediaState(r.photos.pending)).toBe('removed');
    expect(await mediaState(r.photos.failed)).toBe('failed');
    expect(await deleteJobs(r.photos.live)).toBe(1);
    expect(await deleteJobs(r.photos.pending)).toBe(1);
    expect(await deleteJobs(r.photos.failed)).toBe(0);
    expect(await statsQueued()).toBe(1);
    expect(await mailJobs(res.action.id)).toBe(1);
    // A terms removal leaves the trust.
    expect((await user(r.userId)).trusted_at).not.toBeNull();
    expect((await user(r.userId)).trust_hold_at).toBeNull();

    // The restore brings back the text only, and sends no statement.
    await p.owner.query(`DELETE FROM job WHERE kind = 'stats_recompute'`);
    const mails = await allMailJobs();
    const back = await ok(admin, { target_kind: 'review', target_id: r.reviewId, type: 'restore' });
    expect(back.action).toMatchObject({
      type: 'restore',
      affected_user_id: r.userId,
      ground_kind: null,
      ground_ref: null,
      facts: null,
      removed_text: null,
      actor_id: admin.id,
      notice_id: null,
    });
    expect((await reviewOf(r.reviewId)).state).toBe('visible');
    expect(await mediaState(r.photos.live)).toBe('removed');
    expect(await mediaState(r.photos.pending)).toBe('removed');
    expect(await statsQueued()).toBe(1);
    expect(await allMailJobs()).toBe(mails);
  });

  it('a review without a body leaves removed_text null; a law removal ends the trust', async () => {
    const r = await memberWithReview(p, museumId, { body: null });
    await trusted(r.userId);
    const res = await ok(mod, { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...LAW });
    expect(res.action.removed_text).toBeNull();
    expect((await user(r.userId)).trusted_at).toBeNull();
    expect((await user(r.userId)).trust_hold_at).not.toBeNull(); // P3c PR 2: no re-promotion after a sanction
  });

  it('a former member’s review is removed without a statement mail (no one to send it to)', async () => {
    const r = await memberWithReview(p, museumId);
    await p.owner.query(
      `UPDATE review SET user_id = NULL, visit_id = NULL, former_member = true, former_visited_on = '2026-05-01'
        WHERE id = $1`,
      [r.reviewId],
    );
    const mails = await allMailJobs();
    const res = await ok(mod, { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS });
    expect(res.action.affected_user_id).toBeNull();
    expect(await allMailJobs()).toBe(mails);
  });

  it('refusals: missing, already removed, restoring a visible one', async () => {
    const r = await memberWithReview(p, museumId);
    const remove = { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS };
    await refused(mod, { ...remove, target_id: crypto.randomUUID() }, 'not_found');
    await refused(mod, { target_kind: 'review', target_id: r.reviewId, type: 'restore' }, 'state');
    await ok(mod, remove);
    await refused(mod, remove, 'state');
  });

  it('two concurrent removals of one review: one ok, the other state, one action row', async () => {
    const r = await memberWithReview(p, museumId);
    const req = { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS };
    const results = await Promise.all([act(mod, req), act(admin, req)]);
    expect(results.filter((x) => x.ok)).toHaveLength(1);
    expect(results.filter((x) => !x.ok)).toEqual([{ ok: false, refusal: 'state' }]);
    expect(await count('SELECT count(*) AS n FROM moderation_action WHERE target_id = $1', [r.reviewId])).toBe(1);
  });
});

describe('photos', () => {
  it('a terms removal of an approved photo: removed, one media_delete, no hash blocked, trust kept', async () => {
    const m = await photoOf('approved');
    await trusted(m.userId);
    const res = await ok(mod, { target_kind: 'media', target_id: m.mediaId, type: 'remove', ...TERMS });
    expect(res.action).toMatchObject({ target_kind: 'media', type: 'remove', affected_user_id: m.userId });
    expect(await mediaState(m.mediaId)).toBe('removed');
    expect(await deleteJobs(m.mediaId)).toBe(1);
    expect(await count('SELECT count(*) AS n FROM blocked_hash WHERE moderation_action_id = $1', [res.action.id])).toBe(
      0,
    );
    expect((await user(m.userId)).trusted_at).not.toBeNull();
    expect(await mailJobs(res.action.id)).toBe(1);
  });

  it('a law rejection of a pending photo blocks its hash with the action, ends the trust, names the same file', async () => {
    const m = await photoOf('pending_review');
    await trusted(m.userId);
    // The same bytes under three other ids: one live, one approved elsewhere, one already removed.
    const twin = await photoOf('approved');
    const twin2 = await photoOf('pending_review');
    const gone = await photoOf('approved');
    await p.owner.query(`UPDATE media SET state = 'removed' WHERE id = $1`, [gone.mediaId]);
    await p.owner.query('UPDATE media SET sha256 = (SELECT sha256 FROM media WHERE id = $1) WHERE id = ANY($2)', [
      m.mediaId,
      [twin.mediaId, twin2.mediaId, gone.mediaId],
    ]);
    const sha = (await one<{ sha256: Buffer }>('SELECT sha256 FROM media WHERE id = $1', [m.mediaId])).sha256;

    const res = await ok(mod, { target_kind: 'media', target_id: m.mediaId, type: 'reject', ...LAW });
    expect(res.sameFile).toEqual([twin.mediaId, twin2.mediaId].sort());
    expect(await mediaState(m.mediaId)).toBe('removed');
    expect(await one('SELECT reason, moderation_action_id FROM blocked_hash WHERE sha256 = $1', [sha])).toEqual({
      reason: 'copyright',
      moderation_action_id: res.action.id,
    });
    expect((await user(m.userId)).trusted_at).toBeNull();
    expect(await mailJobs(res.action.id)).toBe(1);
    // The twins are untouched; removing one blocks nothing new (the hash is there) and still names the other.
    expect(await mediaState(twin.mediaId)).toBe('approved');
    const again = await ok(mod, { target_kind: 'media', target_id: twin.mediaId, type: 'remove', ...LAW });
    expect(again.sameFile).toEqual([twin2.mediaId]);
    expect(
      (await one<{ moderation_action_id: string }>('SELECT * FROM blocked_hash WHERE sha256 = $1', [sha]))
        .moderation_action_id,
    ).toBe(res.action.id);
  });

  it('the same file is named for a terms removal too', async () => {
    const m = await photoOf('approved');
    const twin = await photoOf('approved');
    await p.owner.query('UPDATE media SET sha256 = (SELECT sha256 FROM media WHERE id = $1) WHERE id = $2', [
      m.mediaId,
      twin.mediaId,
    ]);
    const res = await ok(mod, { target_kind: 'media', target_id: m.mediaId, type: 'remove', ...TERMS });
    expect(res.sameFile).toEqual([twin.mediaId]);
  });

  it('refusals: missing, removing a pending photo, rejecting an approved one, a removed one', async () => {
    const approved = await photoOf('approved');
    const pending = await photoOf('pending_review');
    const req = (id: string, type: string) => ({ target_kind: 'media', target_id: id, type, ...TERMS });
    await refused(mod, req(crypto.randomUUID(), 'remove'), 'not_found');
    await refused(mod, req(pending.mediaId, 'remove'), 'state');
    await refused(mod, req(approved.mediaId, 'reject'), 'state');
    await ok(mod, req(approved.mediaId, 'remove'));
    await refused(mod, req(approved.mediaId, 'remove'), 'state');
  });
});

describe('profiles', () => {
  it('restrict and restore; refusals: missing, deleted, twice, restoring a visible one', async () => {
    const u = await p.newMember();
    const req = (type: string) => ({
      target_kind: 'profile',
      target_id: u.id,
      type,
      ...(type === 'restrict' ? TERMS : {}),
    });
    await refused(mod, req('restore'), 'state');
    const res = await ok(mod, req('restrict'));
    expect(res.action).toMatchObject({ target_kind: 'profile', type: 'restrict', affected_user_id: u.id });
    expect(await mailJobs(res.action.id)).toBe(1);
    const at = await one<{ ok: boolean }>(
      'SELECT profile_restricted_at = (SELECT created_at FROM moderation_action WHERE id = $2) AS ok FROM app_user WHERE id = $1',
      [u.id, res.action.id],
    );
    expect(at.ok).toBe(true); // both the transaction's now()
    await refused(mod, req('restrict'), 'state');
    const mails = await allMailJobs();
    await ok(mod, req('restore'));
    expect(await allMailJobs()).toBe(mails);
    expect(await one('SELECT profile_restricted_at FROM app_user WHERE id = $1', [u.id])).toEqual({
      profile_restricted_at: null,
    });

    await refused(mod, { ...req('restrict'), target_id: crypto.randomUUID() }, 'not_found');
    const deleted = await p.newMember({ status: 'deleted' });
    await refused(mod, { ...req('restrict'), target_id: deleted.id }, 'not_found');
  });

  it('a restricted profile is hidden end to end, as mjk_ssr; a restore brings it all back', async () => {
    const museum = (await p.visible(4)).id;
    const m = await memberWithReview(p, museum, { body: 'Prachtige collectie.' });
    await p.owner.query(
      `UPDATE app_user SET settings = '{"visits_visibility":"public","wishlist_visibility":"public"}'::jsonb
        WHERE id = $1`,
      [m.userId],
    );
    await p.owner.query("UPDATE visit SET created_at = now() - interval '3 days' WHERE user_id = $1", [m.userId]);
    await p.addWishlist(m.userId, (await p.visible(5)).id);
    const photo = (await ph.photo({ userId: m.userId, museumId: museum, reviewId: m.reviewId, state: 'approved' })).id;

    const ssr = async (sql: string, params: unknown[]) => (await p.pools.ssr.query(sql, params)).rows;
    const profile = () => ssr('SELECT handle FROM pub_profile WHERE handle = $1', [m.handle]);
    const visitLog = () => ssr('SELECT * FROM public.pub_visit_log($1)', [m.handle]);
    const wishlist = () => ssr('SELECT * FROM public.pub_wishlist_of($1)', [m.handle]);
    const byUser = () => ssr('SELECT * FROM public.pub_reviews_of_user($1, NULL, 50)', [m.handle]);
    const review = () => ssr('SELECT * FROM public.pub_review($1)', [m.reviewId]);
    const ofMuseum = async () =>
      (await ssr('SELECT * FROM public.pub_reviews_of_museum($1, NULL, 50)', [museum])).filter(
        (r) => r.id === m.reviewId,
      );
    const media = () => ssr('SELECT id, author_handle FROM pub_media WHERE id = $1', [photo]);
    const shown = async () => {
      expect(await profile()).toHaveLength(1);
      expect(await visitLog()).toHaveLength(1);
      expect(await wishlist()).toHaveLength(1);
      expect(await byUser()).toHaveLength(1);
      for (const rows of [await review(), await ofMuseum()])
        expect(rows).toMatchObject([{ author_handle: m.handle, author_display_name: 'Member' }]);
      expect(await media()).toEqual([{ id: photo, author_handle: m.handle }]);
    };
    await shown();

    await ok(mod, { target_kind: 'profile', target_id: m.userId, type: 'restrict', ...TERMS });
    expect(await profile()).toEqual([]);
    expect(await visitLog()).toEqual([]);
    expect(await wishlist()).toEqual([]);
    expect(await byUser()).toEqual([]);
    for (const rows of [await review(), await ofMuseum()])
      expect(rows).toMatchObject([
        { id: m.reviewId, body: 'Prachtige collectie.', author_handle: null, author_display_name: null },
      ]);
    expect(await media()).toEqual([{ id: photo, author_handle: null }]);

    await ok(mod, { target_kind: 'profile', target_id: m.userId, type: 'restore' });
    await shown();
  });
});

describe('bans', () => {
  const ban = (id: string, extra: Record<string, unknown> = {}) => ({
    target_kind: 'user',
    target_id: id,
    type: 'ban',
    ...TERMS,
    ...extra,
  });
  const unban = (id: string) => ({ target_kind: 'user', target_id: id, type: 'unban' });

  it('a temporary ban: status, end, reason, sessions gone, trust ended, a statement; the unban clears it', async () => {
    const u = await p.newMember();
    await trusted(u.id);
    await startSession(p.db, { userId: u.id, host: 'public', method: 'code', sentToken: null });
    const until = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const res = await ok(mod, ban(u.id, { until }));
    expect(res.action).toMatchObject({ type: 'ban', affected_user_id: u.id, ground_ref: 'spam' });
    expect(res.action.until?.toISOString()).toBe(until);
    const row = await user(u.id);
    expect(row).toMatchObject({ status: 'banned', ban_reason: 'spam', trusted_at: null });
    expect(row.trust_hold_at).not.toBeNull();
    expect(row.banned_until?.toISOString()).toBe(until);
    expect(await count('SELECT count(*) AS n FROM session WHERE user_id = $1', [u.id])).toBe(0);
    expect(await mailJobs(res.action.id)).toBe(1);

    const mails = await allMailJobs();
    const back = await ok(mod, unban(u.id));
    expect(back.action).toMatchObject({ type: 'unban', affected_user_id: u.id, until: null, ground_kind: null });
    expect(await user(u.id)).toMatchObject({ status: 'active', banned_until: null, ban_reason: null });
    expect(await allMailJobs()).toBe(mails);
  });

  it('a permanent ban under the law', async () => {
    const u = await p.newMember();
    const res = await ok(admin, ban(u.id, { ground_kind: 'law', ground_ref: 'threat' }));
    expect(res.action.until).toBeNull();
    expect(await user(u.id)).toMatchObject({ status: 'banned', banned_until: null, ban_reason: 'threat' });
  });

  it('refusals: missing, deleted, banned twice, unbanning an active member, an end in the past', async () => {
    const u = await p.newMember();
    await refused(mod, ban(crypto.randomUUID()), 'not_found');
    await refused(mod, unban(crypto.randomUUID()), 'not_found');
    const deleted = await p.newMember({ status: 'deleted' });
    await refused(mod, ban(deleted.id), 'not_found');
    await refused(mod, unban(u.id), 'state');
    await refused(mod, ban(u.id, { until: new Date(Date.now() - 60_000).toISOString() }), 'until');
    await ok(mod, ban(u.id));
    await refused(mod, ban(u.id), 'state');
  });

  it('a moderator bans no staff; an admin bans a moderator; nobody bans or unbans themselves', async () => {
    const otherMod = await p.newUser({ role: 'moderator' });
    const otherAdmin = await p.newUser({ role: 'admin' });
    await refused(mod, ban(otherMod.id), 'staff_target');
    await refused(mod, ban(otherAdmin.id), 'staff_target');
    await refused(mod, ban(mod.id), 'self');
    await refused(admin, ban(admin.id), 'self');
    await ok(admin, ban(otherMod.id));
    await refused(mod, unban(otherMod.id), 'staff_target');
    const bannedAdmin = await p.newUser({ role: 'admin', status: 'banned' });
    await refused({ id: bannedAdmin.id, role: 'admin' }, unban(bannedAdmin.id), 'self');
    await ok(admin, unban(otherMod.id));
  });
});

describe('self', () => {
  it('nobody acts on their own review, photo or profile (P3c security review L1); another moderator may', async () => {
    const m = await reviewWithPhotos();
    const pending = await photoOf('pending_review');
    await p.owner.query("UPDATE app_user SET role = 'moderator' WHERE id = $1", [m.userId]);
    await p.owner.query("UPDATE app_user SET role = 'admin' WHERE id = $1", [pending.userId]);
    const me: Actor = { id: m.userId, role: 'moderator' };
    const meAdmin: Actor = { id: pending.userId, role: 'admin' };
    const review = (type: string) => ({
      target_kind: 'review',
      target_id: m.reviewId,
      type,
      ...(type === 'remove' ? TERMS : {}),
    });
    const profile = (type: string) => ({
      target_kind: 'profile',
      target_id: m.userId,
      type,
      ...(type === 'restrict' ? TERMS : {}),
    });
    await refused(me, review('remove'), 'self');
    await refused(me, { target_kind: 'media', target_id: m.photos.live, type: 'remove', ...TERMS }, 'self');
    await refused(meAdmin, { target_kind: 'media', target_id: pending.mediaId, type: 'reject', ...TERMS }, 'self');
    await refused(me, profile('restrict'), 'self');
    // Restoring what another moderator removed or restricted is refused too.
    await ok(mod, review('remove'));
    await refused(me, review('restore'), 'self');
    await ok(mod, profile('restrict'));
    await refused(me, profile('restore'), 'self');
    await ok(admin, review('restore'));
    await ok(admin, profile('restore'));
  });
});

it('takeAction writes no audit_log row', async () => {
  expect(await count('SELECT count(*) AS n FROM audit_log')).toBe(0);
});
