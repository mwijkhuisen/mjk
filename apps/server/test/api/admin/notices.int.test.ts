import { randomUUID } from 'node:crypto';
import { ActionResult, AdminNoticeDetail, AdminNoticeList, ErrorBody } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addReview } from '../../reviews/fixtures.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c WP1.6: the notice queue. The lists (order, cursor, age, urgent and runbook, appeals left out), the detail
// with the notifier and the target as reported (the body in force when the notice came in, after one and two
// edits), and the decision: no action, an action, the mail jobs, the second decision's 409 and a race.

let api: AdminApi;
let mod: Staff;
let admin: Staff;
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
  mod = await api.staff('moderator');
  admin = await api.staff('admin');
}, 180_000);
afterAll(() => api?.close());

const TERMS = { ground_kind: 'terms', ground_ref: 'spam', facts: 'Reclame voor een webwinkel.' } as const;
const decisionMail = (id: string) =>
  api.count(`SELECT count(*) AS n FROM job WHERE kind = 'mail_moderation' AND payload = $1::jsonb`, [
    JSON.stringify({ mail: 'decision', id }),
  ]);
const auditRows = (id: string) =>
  api.rows<{ action: string; actor_kind: string; detail: Record<string, unknown> }>(
    `SELECT action, actor_kind, detail FROM audit_log WHERE target_id = $1 ORDER BY at`,
    [id],
  );

describe('GET /notices', () => {
  it('lists the open ones oldest first, pages by cursor, and shows age, urgency and the runbook', async () => {
    const target = randomUUID();
    const ids = [
      await api.notice({ target_id: target, category: 'terms', receivedAgoS: 5000 }),
      await api.notice({ target_id: target, category: 'threat', receivedAgoS: 4000 }),
      await api.notice({ target_id: target, category: 'csam', receivedAgoS: 3000, anonymous: true }),
      await api.notice({ target_id: target, category: 'privacy', receivedAgoS: 2000 }),
      await api.notice({ target_id: target, category: 'copyright', receivedAgoS: 1000 }),
    ];
    // An appeal and a decided notice are not in the open list.
    const appeal = await api.notice({ target_kind: 'notice', target_id: ids[0] as string, category: 'appeal' });
    const decided = await api.notice({ target_id: target, category: 'terms', decision: 'no_action' });

    const seen: Array<ReturnType<typeof AdminNoticeList.parse>['items'][number]> = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res = await mod.call('GET', '/api/admin/notices', undefined, {
        query: `state=open&limit=2${cursor === undefined ? '' : `&cursor=${cursor}`}`,
      });
      expect(res.status).toBe(200);
      const body = AdminNoticeList.parse(res.body);
      expect(body.items.length).toBeLessThanOrEqual(2);
      seen.push(...body.items);
      cursor = body.next_cursor ?? undefined;
      pages += 1;
    } while (cursor !== undefined && pages < 10);

    const mine = seen.filter((n) => ids.includes(n.id));
    expect(mine.map((n) => n.id)).toEqual(ids);
    expect(seen.map((n) => n.id)).not.toContain(appeal);
    expect(seen.map((n) => n.id)).not.toContain(decided);
    expect(new Set(seen.map((n) => n.id)).size).toBe(seen.length);
    expect(pages).toBeGreaterThanOrEqual(3);
    expect(mine.map((n) => [n.urgent, n.runbook])).toEqual([
      [false, null],
      [true, 'art18'],
      [true, 'csam'],
      [false, null],
      [false, null],
    ]);
    expect(mine.every((n) => n.decision === null)).toBe(true);
    // age_s is whole seconds from the database clock.
    const ages = mine.map((n) => n.age_s);
    ages.forEach((age, i) => {
      const expected = [5000, 4000, 3000, 2000, 1000][i] as number;
      expect(Number.isInteger(age)).toBe(true);
      expect(age).toBeGreaterThanOrEqual(expected);
      expect(age).toBeLessThan(expected + 120);
    });
  });

  it('lists the decided ones newest decision first', async () => {
    const target = randomUUID();
    const first = await api.notice({ target_id: target, decision: 'no_action' });
    await api.p.owner.query(`UPDATE notice SET decided_at = now() - interval '1 hour' WHERE id = $1`, [first]);
    const second = await api.notice({ target_id: target, decision: 'no_action' });
    const res = await admin.call('GET', '/api/admin/notices', undefined, { query: 'state=decided&limit=50' });
    const ids = AdminNoticeList.parse(res.body).items.map((n) => n.id);
    expect(ids.indexOf(second)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(second)).toBeLessThan(ids.indexOf(first));
  });

  it('refuses a bad state, limit, cursor and an unknown parameter with a 400', async () => {
    for (const query of ['state=all', 'limit=0', 'limit=51', 'cursor=x', 'cursor=e30', 'foo=1', 'limit=2&limit=3']) {
      const res = await mod.call('GET', '/api/admin/notices', undefined, { query });
      expect(res.status, query).toBe(400);
      expect(ErrorBody.safeParse(res.body).success).toBe(true);
    }
  });

  it('refuses a cursor of the other state', async () => {
    const target = randomUUID();
    await api.notice({ target_id: target });
    await api.notice({ target_id: target });
    const open = AdminNoticeList.parse(
      (await mod.call('GET', '/api/admin/notices', undefined, { query: 'limit=1' })).body,
    );
    expect(open.next_cursor).not.toBeNull();
    const res = await mod.call('GET', '/api/admin/notices', undefined, {
      query: `state=decided&cursor=${open.next_cursor}`,
    });
    expect(res.status).toBe(400);
  });

  it('refuses a well-shaped cursor with an impossible time before any SQL', async () => {
    const forged = (t: string) =>
      Buffer.from(JSON.stringify({ s: 'open', t, i: randomUUID() }), 'utf8').toString('base64url');
    for (const t of [
      '2026-13-01T00:00:00.000000Z',
      '2026-02-30T00:00:00.000000Z',
      '2026-11-29T25:00:00.000000Z',
      '0000-01-01T00:00:00.000000Z',
    ]) {
      const res = await mod.call('GET', '/api/admin/notices', undefined, { query: `cursor=${forged(t)}` });
      expect(res.status, t).toBe(400);
      expect(res.body).toMatchObject({ fields: ['cursor'] });
    }
  });
});

describe('GET /notices/:id', () => {
  it('shows the notifier, the explanation and a review as it stands', async () => {
    const r = await api.review('Een mooi museum.');
    const id = await api.notice({ target_id: r.reviewId, category: 'defamation', explanation: 'Dit is onwaar.' });
    const res = await mod.call('GET', `/api/admin/notices/${id}`);
    expect(res.status).toBe(200);
    const d = AdminNoticeDetail.parse(res.body);
    expect(d).toMatchObject({
      id,
      category: 'defamation',
      explanation: 'Dit is onwaar.',
      notifier_name: 'A. Melder',
      locale: 'nl',
      decision: null,
      decided_at: null,
      actions: [],
      urgent: false,
      runbook: null,
      target: {
        kind: 'review',
        id: r.reviewId,
        state: 'visible',
        museum_id: r.museumId,
        user_id: r.userId,
        author_handle: r.handle,
        rating: 4,
        body: 'Een mooi museum.',
        reported_body: null,
        edited_after_notice: false,
      },
    });
    expect(d.notifier_email).toMatch(/^melder\d+\.\d+@example\.org$/);
    expect(d.target.kind === 'review' && d.target.museum_name.length > 0).toBe(true);
  });

  it('a csam notice may be anonymous: no name, no email', async () => {
    const r = await api.review();
    const id = await api.notice({ target_id: r.reviewId, category: 'csam', anonymous: true });
    const d = AdminNoticeDetail.parse((await admin.call('GET', `/api/admin/notices/${id}`)).body);
    expect([d.notifier_name, d.notifier_email, d.urgent, d.runbook]).toEqual([null, null, true, 'csam']);
  });

  it('shows the body in force when the notice came in, after one edit and after two', async () => {
    const r = await api.review('tweede versie');
    const received = 1000;
    const id = await api.notice({ target_id: r.reviewId, receivedAgoS: received });
    const revise = (body: string, agoS: number) =>
      api.p.owner.query(
        `INSERT INTO review_revision (review_id, rating, body, created_at)
         VALUES ($1, 4, $2, now() - make_interval(secs => $3))`,
        [r.reviewId, body, agoS],
      );
    const detail = async () => {
      const d = AdminNoticeDetail.parse((await mod.call('GET', `/api/admin/notices/${id}`)).body);
      if (d.target.kind !== 'review') throw new Error('not a review');
      return d.target;
    };

    // An edit before the notice does not count: the body then was the one now.
    await revise('eerste versie', 2000);
    expect(await detail()).toMatchObject({ body: 'tweede versie', reported_body: null, edited_after_notice: false });

    // One edit after it: the revision holds what the edit replaced, which is what was in force.
    await revise('tweede versie', 500);
    expect(await detail()).toMatchObject({ body: 'tweede versie', reported_body: null, edited_after_notice: true });
    await api.p.owner.query(`UPDATE review SET body = 'derde versie' WHERE id = $1`, [r.reviewId]);
    expect(await detail()).toMatchObject({
      body: 'derde versie',
      reported_body: 'tweede versie',
      edited_after_notice: true,
    });

    // A second edit after it: still the earliest revision after the notice.
    await revise('derde versie', 200);
    await api.p.owner.query(`UPDATE review SET body = 'vierde versie' WHERE id = $1`, [r.reviewId]);
    expect(await detail()).toMatchObject({
      body: 'vierde versie',
      reported_body: 'tweede versie',
      edited_after_notice: true,
    });
  });

  it('shows a removed review and no author handle for a banned author', async () => {
    const r = await api.review();
    await api.p.owner.query(`UPDATE review SET state = 'removed' WHERE id = $1`, [r.reviewId]);
    await api.p.owner.query(`UPDATE app_user SET status = 'banned' WHERE id = $1`, [r.userId]);
    const id = await api.notice({ target_id: r.reviewId });
    const d = AdminNoticeDetail.parse((await mod.call('GET', `/api/admin/notices/${id}`)).body);
    expect(d.target).toMatchObject({ kind: 'review', state: 'removed', author_handle: null });
  });

  it('shows a photo and a profile', async () => {
    const r = await api.review();
    const mediaId = await api.photo(r.userId, r.museumId, r.reviewId);
    const photoNotice = await api.notice({ target_kind: 'media', target_id: mediaId, category: 'portrait' });
    const p = AdminNoticeDetail.parse((await mod.call('GET', `/api/admin/notices/${photoNotice}`)).body);
    expect(p.target).toMatchObject({
      kind: 'media',
      id: mediaId,
      state: 'pending_review',
      review_id: r.reviewId,
      user_id: r.userId,
      width: 1200,
      height: 900,
    });

    await api.p.owner.query(`UPDATE app_user SET profile_restricted_at = now() WHERE id = $1`, [r.userId]);
    const profileNotice = await api.notice({ target_kind: 'profile', target_id: r.userId, category: 'privacy' });
    const q = AdminNoticeDetail.parse((await mod.call('GET', `/api/admin/notices/${profileNotice}`)).body);
    expect(q.target).toEqual({
      kind: 'profile',
      user_id: r.userId,
      handle: r.handle,
      display_name: 'Member',
      restricted: true,
    });
  });

  it('a target that no longer exists is gone', async () => {
    for (const kind of ['review', 'media', 'profile'] as const) {
      const id = await api.notice({ target_kind: kind, target_id: randomUUID() });
      const d = AdminNoticeDetail.parse((await mod.call('GET', `/api/admin/notices/${id}`)).body);
      expect(d.target).toEqual({ kind: 'gone' });
    }
  });

  it('lists the actions taken on the notice, with both handles', async () => {
    const r = await api.review();
    const id = await api.notice({ target_id: r.reviewId });
    expect(
      (
        await mod.call('POST', `/api/admin/notices/${id}/decision`, {
          decision: 'action_taken',
          action: { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS },
        })
      ).status,
    ).toBe(200);
    const d = AdminNoticeDetail.parse((await mod.call('GET', `/api/admin/notices/${id}`)).body);
    expect(d.decision).toBe('action_taken');
    expect(d.decided_at).not.toBeNull();
    expect(d.actions).toHaveLength(1);
    expect(d.actions[0]).toMatchObject({
      type: 'remove',
      notice_id: id,
      actor_handle: mod.handle,
      affected_handle: r.handle,
      automated: false,
    });
  });

  it('an appeal’s id, an unknown id and a bad id', async () => {
    const appeal = await api.notice({ target_kind: 'notice', target_id: randomUUID(), category: 'appeal' });
    expect((await mod.call('GET', `/api/admin/notices/${appeal}`)).status).toBe(404);
    expect((await mod.call('GET', `/api/admin/notices/${randomUUID()}`)).status).toBe(404);
    expect((await mod.call('GET', '/api/admin/notices/not-a-uuid')).status).toBe(400);
  });
});

describe('POST /notices/:id/decision', () => {
  it('no_action: 204, the decision is set and the notifier’s mail is queued', async () => {
    const r = await api.review();
    const id = await api.notice({ target_id: r.reviewId });
    const res = await mod.call('POST', `/api/admin/notices/${id}/decision`, { decision: 'no_action' });
    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const [row] = await api.rows<{ decision: string; decided_at: Date }>(
      'SELECT decision, decided_at FROM notice WHERE id = $1',
      [id],
    );
    expect(row?.decision).toBe('no_action');
    expect(row?.decided_at).toBeInstanceOf(Date);
    expect(await decisionMail(id)).toBe(1);
    expect(await api.count('SELECT count(*) AS n FROM moderation_action WHERE notice_id = $1', [id])).toBe(0);
    expect(await auditRows(id)).toEqual([
      { action: 'notice.decide', actor_kind: 'moderator', detail: { decision: 'no_action', action_id: null } },
    ]);
  });

  it('action_taken: the action carries the notice, the decision and both mails are queued', async () => {
    const r = await api.review();
    const id = await api.notice({ target_id: r.reviewId });
    const res = await mod.call('POST', `/api/admin/notices/${id}/decision`, {
      decision: 'action_taken',
      action: { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS },
    });
    expect(res.status).toBe(200);
    const body = ActionResult.parse(res.body);
    expect(body.action).toMatchObject({ type: 'remove', notice_id: id, target_id: r.reviewId, ground_ref: 'spam' });
    const [n] = await api.rows<{ decision: string }>('SELECT decision FROM notice WHERE id = $1', [id]);
    expect(n?.decision).toBe('action_taken');
    expect(await decisionMail(id)).toBe(1);
    expect(
      await api.count(`SELECT count(*) AS n FROM job WHERE kind = 'mail_moderation' AND payload = $1::jsonb`, [
        JSON.stringify({ mail: 'sor', id: body.action.id }),
      ]),
    ).toBe(1);
    expect(await auditRows(id)).toEqual([
      {
        action: 'notice.decide',
        actor_kind: 'moderator',
        detail: { decision: 'action_taken', action_id: body.action.id },
      },
    ]);
  });

  it('a notice on a review may end in a ban of its author, and only an admin may ban a moderator', async () => {
    const r = await api.review();
    const id = await api.notice({ target_id: r.reviewId, category: 'threat' });
    const ban = {
      target_kind: 'user',
      target_id: r.userId,
      type: 'ban',
      ground_kind: 'law',
      ground_ref: 'threat',
      facts: 'Een bedreiging.',
    };
    const res = await admin.call('POST', `/api/admin/notices/${id}/decision`, {
      decision: 'action_taken',
      action: ban,
    });
    expect(res.status).toBe(200);
    expect(
      (await api.rows<{ status: string }>('SELECT status FROM app_user WHERE id = $1', [r.userId]))[0]?.status,
    ).toBe('banned');

    // A moderator who targets an admin is refused, and the notice stays open.
    const other = await api.notice({ target_id: r.reviewId });
    const refused = await mod.call('POST', `/api/admin/notices/${other}/decision`, {
      decision: 'action_taken',
      action: { ...ban, target_id: admin.id },
    });
    expect(refused.status).toBe(403);
    expect(
      (await api.rows<{ decision: string | null }>('SELECT decision FROM notice WHERE id = $1', [other]))[0]?.decision,
    ).toBeNull();
  });

  it('an anonymous csam notice has no mail to send', async () => {
    const r = await api.review();
    const id = await api.notice({ target_id: r.reviewId, category: 'csam', anonymous: true });
    expect((await admin.call('POST', `/api/admin/notices/${id}/decision`, { decision: 'no_action' })).status).toBe(204);
    expect(await decisionMail(id)).toBe(0);
    expect(await auditRows(id)).toHaveLength(1);
  });

  it('a refused action leaves the notice open, with no mail and no audit row', async () => {
    const r = await api.review();
    await api.p.owner.query(`UPDATE review SET state = 'removed' WHERE id = $1`, [r.reviewId]);
    const id = await api.notice({ target_id: r.reviewId });
    const res = await mod.call('POST', `/api/admin/notices/${id}/decision`, {
      decision: 'action_taken',
      action: { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS },
    });
    expect(res.status).toBe(409);
    expect(
      (await api.rows<{ decision: string | null }>('SELECT decision FROM notice WHERE id = $1', [id]))[0]?.decision,
    ).toBeNull();
    expect(await decisionMail(id)).toBe(0);
    expect(await auditRows(id)).toEqual([]);
    expect(await api.count('SELECT count(*) AS n FROM moderation_action WHERE notice_id = $1', [id])).toBe(0);
  });

  it('a second decision is a 409 and changes nothing', async () => {
    const r = await api.review();
    const id = await api.notice({ target_id: r.reviewId });
    expect((await mod.call('POST', `/api/admin/notices/${id}/decision`, { decision: 'no_action' })).status).toBe(204);
    const again = await admin.call('POST', `/api/admin/notices/${id}/decision`, {
      decision: 'action_taken',
      action: { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS },
    });
    expect(again.status).toBe(409);
    expect(ErrorBody.parse(again.body)).toEqual({ error: 'conflict' });
    expect((await api.rows<{ state: string }>('SELECT state FROM review WHERE id = $1', [r.reviewId]))[0]?.state).toBe(
      'visible',
    );
    expect(await decisionMail(id)).toBe(1);
    expect(await auditRows(id)).toHaveLength(1);
  });

  it('two decisions at once: one 200 and one 409', async () => {
    const r = await api.review();
    const id = await api.notice({ target_id: r.reviewId });
    const body = {
      decision: 'action_taken',
      action: { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS },
    };
    const [a, b] = await Promise.all([
      mod.call('POST', `/api/admin/notices/${id}/decision`, body),
      admin.call('POST', `/api/admin/notices/${id}/decision`, body),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await api.count('SELECT count(*) AS n FROM moderation_action WHERE notice_id = $1', [id])).toBe(1);
    expect(await decisionMail(id)).toBe(1);
    expect(await auditRows(id)).toHaveLength(1);
  });

  it('action_taken with the id of an earlier action on the same item: 204, no new action, the mail and the audit row', async () => {
    const r = await api.review();
    const first = await api.notice({ target_id: r.reviewId });
    const second = await api.notice({ target_id: r.reviewId });
    const removed = ActionResult.parse(
      (
        await mod.call('POST', `/api/admin/notices/${first}/decision`, {
          decision: 'action_taken',
          action: { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS },
        })
      ).body,
    ).action.id;
    const actions = await api.count('SELECT count(*) AS n FROM moderation_action');
    const res = await admin.call('POST', `/api/admin/notices/${second}/decision`, {
      decision: 'action_taken',
      action_id: removed,
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await api.count('SELECT count(*) AS n FROM moderation_action')).toBe(actions);
    const [n] = await api.rows<{ decision: string }>('SELECT decision FROM notice WHERE id = $1', [second]);
    expect(n?.decision).toBe('action_taken');
    expect(await decisionMail(second)).toBe(1);
    expect(await auditRows(second)).toEqual([
      { action: 'notice.decide', actor_kind: 'admin', detail: { decision: 'action_taken', action_id: removed } },
    ]);

    // A profile notice may point at a ban of that member.
    const ban = ActionResult.parse(
      (
        await admin.call('POST', '/api/admin/actions', {
          target_kind: 'user',
          target_id: r.userId,
          type: 'ban',
          ...TERMS,
        })
      ).body,
    ).action.id;
    const profile = await api.notice({ target_kind: 'profile', target_id: r.userId });
    expect(
      (await mod.call('POST', `/api/admin/notices/${profile}/decision`, { decision: 'action_taken', action_id: ban }))
        .status,
    ).toBe(204);
  });

  it('action_taken with an action of another item, an unknown one or one without a statement: 422, nothing written', async () => {
    const r = await api.review();
    const other = await api.review();
    const first = await api.notice({ target_id: other.reviewId });
    const otherRemoval = ActionResult.parse(
      (
        await mod.call('POST', `/api/admin/notices/${first}/decision`, {
          decision: 'action_taken',
          action: { target_kind: 'review', target_id: other.reviewId, type: 'remove', ...TERMS },
        })
      ).body,
    ).action.id;
    const removal = ActionResult.parse(
      (
        await mod.call('POST', '/api/admin/actions', {
          target_kind: 'review',
          target_id: r.reviewId,
          type: 'remove',
          ...TERMS,
        })
      ).body,
    ).action.id;
    const restore = ActionResult.parse(
      (
        await admin.call('POST', '/api/admin/actions', {
          target_kind: 'review',
          target_id: r.reviewId,
          type: 'restore',
        })
      ).body,
    ).action.id;
    // A ban of the author is not an action on the review.
    const ban = ActionResult.parse(
      (
        await admin.call('POST', '/api/admin/actions', {
          target_kind: 'user',
          target_id: r.userId,
          type: 'ban',
          ...TERMS,
        })
      ).body,
    ).action.id;
    expect(removal).not.toBe(restore);
    const id = await api.notice({ target_id: r.reviewId });
    for (const action_id of [otherRemoval, randomUUID(), restore, ban]) {
      const res = await mod.call('POST', `/api/admin/notices/${id}/decision`, { decision: 'action_taken', action_id });
      expect(res.status, action_id).toBe(422);
      expect(ErrorBody.parse(res.body)).toEqual({ error: 'invalid', fields: ['action_id'] });
    }
    expect(
      (await api.rows<{ decision: string | null }>('SELECT decision FROM notice WHERE id = $1', [id]))[0]?.decision,
    ).toBeNull();
    expect(await decisionMail(id)).toBe(0);
    expect(await auditRows(id)).toEqual([]);
  });

  it('nobody decides a notice about their own review, photo or profile: 409 before any write (P3c security review L1)', async () => {
    const museumId = (await api.p.visible(5)).id;
    const visitId = await api.p.addVisit(mod.id, museumId);
    const reviewId = await addReview(api.p, { userId: mod.id, museumId, visitId, rating: 4, body: 'Mijn eigen.' });
    const photoId = await api.photo(mod.id, museumId, reviewId, 'approved');
    const ids = [
      await api.notice({ target_id: reviewId }),
      await api.notice({ target_kind: 'media', target_id: photoId }),
      await api.notice({ target_kind: 'profile', target_id: mod.id }),
    ];
    for (const id of ids) {
      for (const body of [
        { decision: 'no_action' },
        {
          decision: 'action_taken',
          action: { target_kind: 'profile', target_id: mod.id, type: 'restrict', ...TERMS },
        },
      ]) {
        const res = await mod.call('POST', `/api/admin/notices/${id}/decision`, body);
        expect(res.status, id).toBe(409);
        expect(ErrorBody.parse(res.body)).toEqual({ error: 'conflict' });
      }
      expect(
        (await api.rows<{ decision: string | null }>('SELECT decision FROM notice WHERE id = $1', [id]))[0]?.decision,
      ).toBeNull();
      expect(await decisionMail(id)).toBe(0);
      expect(await auditRows(id)).toEqual([]);
    }
    // Another member of staff decides it.
    expect((await admin.call('POST', `/api/admin/notices/${ids[0]}/decision`, { decision: 'no_action' })).status).toBe(
      204,
    );
  });

  it('an appeal, an unknown notice, a bad id and a bad body', async () => {
    const appeal = await api.notice({ target_kind: 'notice', target_id: randomUUID(), category: 'appeal' });
    expect((await admin.call('POST', `/api/admin/notices/${appeal}/decision`, { decision: 'no_action' })).status).toBe(
      404,
    );
    expect(
      (await admin.call('POST', `/api/admin/notices/${randomUUID()}/decision`, { decision: 'no_action' })).status,
    ).toBe(404);
    expect((await admin.call('POST', '/api/admin/notices/nope/decision', { decision: 'no_action' })).status).toBe(400);
    const r = await api.review();
    const id = await api.notice({ target_id: r.reviewId });
    for (const body of [
      {},
      { decision: 'appeal_granted' },
      { decision: 'action_taken' },
      { decision: 'no_action', x: 1 },
    ]) {
      expect((await admin.call('POST', `/api/admin/notices/${id}/decision`, body)).status, JSON.stringify(body)).toBe(
        400,
      );
    }
    expect(
      (await api.rows<{ decision: string | null }>('SELECT decision FROM notice WHERE id = $1', [id]))[0]?.decision,
    ).toBeNull();
  });
});
