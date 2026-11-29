import { randomUUID } from 'node:crypto';
import { ActionResult, AdminAppealList, ErrorBody } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c WP1.6: the appeals, an admin's alone. The list with the original (the appealed action or notice, or null
// when it is gone), the decision with its mail job, a second decision's 409, and that a granted appeal changes
// nothing by itself.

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
const appealMail = (id: string) =>
  api.count(`SELECT count(*) AS n FROM job WHERE kind = 'mail_moderation' AND payload = $1::jsonb`, [
    JSON.stringify({ mail: 'appeal_decision', id }),
  ]);

/** A removed review, the action that removed it, and an appeal against that action. */
async function appealedAction(receivedAgoS = 0) {
  const r = await api.review();
  const res = await mod.call('POST', '/api/admin/actions', {
    target_kind: 'review',
    target_id: r.reviewId,
    type: 'remove',
    ...TERMS,
  });
  const action = ActionResult.parse(res.body).action;
  const appeal = await api.notice({
    target_kind: 'moderation_action',
    target_id: action.id,
    category: 'appeal',
    explanation: 'Dit was ten onrechte.',
    receivedAgoS,
  });
  return { ...r, action, appeal };
}

describe('GET /appeals', () => {
  it('is for admins only', async () => {
    expect((await mod.call('GET', '/api/admin/appeals')).status).toBe(403);
    expect((await admin.call('GET', '/api/admin/appeals')).status).toBe(200);
  });

  it('lists the open appeals oldest first, each with what it contests', async () => {
    const a = await appealedAction(500);
    // An appeal against a notice's decision.
    const noticeId = await api.notice({ target_id: a.reviewId, decision: 'no_action', receivedAgoS: 300 });
    const second = await api.notice({
      target_kind: 'notice',
      target_id: noticeId,
      category: 'appeal',
      receivedAgoS: 100,
    });
    // And one whose original is gone.
    const orphan = await api.notice({
      target_kind: 'moderation_action',
      target_id: randomUUID(),
      category: 'appeal',
      receivedAgoS: 50,
    });
    // A notice and a decided appeal are not in the open list.
    const plain = await api.notice({ target_id: a.reviewId });
    const done = await api.notice({
      target_kind: 'notice',
      target_id: randomUUID(),
      category: 'appeal',
      decision: 'appeal_denied',
    });

    const res = await admin.call('GET', '/api/admin/appeals', undefined, { query: 'state=open&limit=50' });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const list = AdminAppealList.parse(res.body);
    const ids = list.items.map((i) => i.id);
    expect(ids).not.toContain(plain);
    expect(ids).not.toContain(done);
    const mine = list.items.filter((i) => [a.appeal, second, orphan].includes(i.id));
    expect(mine.map((i) => i.id)).toEqual([a.appeal, second, orphan]);
    expect(mine[0]).toMatchObject({
      target_kind: 'moderation_action',
      target_id: a.action.id,
      explanation: 'Dit was ten onrechte.',
      decision: null,
      decided_at: null,
      original: {
        id: a.action.id,
        type: 'remove',
        actor_handle: mod.handle,
        affected_handle: a.handle,
        facts: TERMS.facts,
      },
    });
    expect(mine[1]).toMatchObject({
      target_kind: 'notice',
      original: { id: noticeId, category: 'terms', decision: 'no_action', urgent: false, runbook: null },
    });
    expect(mine[2]?.original).toBeNull();
    for (const i of mine) expect(i.age_s).toBeGreaterThanOrEqual(0);
  });

  it('pages by cursor and lists the decided ones newest first', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++)
      ids.push(
        await api.notice({
          target_kind: 'notice',
          target_id: randomUUID(),
          category: 'appeal',
          receivedAgoS: 9000 - i,
        }),
      );
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const list = AdminAppealList.parse(
        (
          await admin.call('GET', '/api/admin/appeals', undefined, {
            query: `limit=2${cursor === undefined ? '' : `&cursor=${cursor}`}`,
          })
        ).body,
      );
      seen.push(...list.items.map((i) => i.id));
      cursor = list.next_cursor ?? undefined;
      pages += 1;
    } while (cursor !== undefined && pages < 10);
    expect(seen.filter((i) => ids.includes(i))).toEqual(ids);

    const first = ids[0] as string;
    const last = ids[2] as string;
    expect(
      (await admin.call('POST', `/api/admin/appeals/${first}/decision`, { decision: 'appeal_denied' })).status,
    ).toBe(204);
    expect(
      (await admin.call('POST', `/api/admin/appeals/${last}/decision`, { decision: 'appeal_granted' })).status,
    ).toBe(204);
    const decided = AdminAppealList.parse(
      (await admin.call('GET', '/api/admin/appeals', undefined, { query: 'state=decided&limit=50' })).body,
    ).items;
    expect(decided.map((i) => i.id).filter((i) => ids.includes(i))).toEqual([last, first]);
    expect(decided.find((i) => i.id === last)).toMatchObject({ decision: 'appeal_granted' });
  });
});

describe('POST /appeals/:id/decision', () => {
  it('granted: sets the decision and queues the mail, and changes nothing else', async () => {
    const a = await appealedAction();
    const res = await admin.call('POST', `/api/admin/appeals/${a.appeal}/decision`, { decision: 'appeal_granted' });
    expect(res.status).toBe(204);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const [n] = await api.rows<{ decision: string; decided_at: Date | null }>(
      'SELECT decision, decided_at FROM notice WHERE id = $1',
      [a.appeal],
    );
    expect(n?.decision).toBe('appeal_granted');
    expect(n?.decided_at).toBeInstanceOf(Date);
    expect(await appealMail(a.appeal)).toBe(1);
    // The review stays removed until the admin restores it with an action of its own.
    expect((await api.rows<{ state: string }>('SELECT state FROM review WHERE id = $1', [a.reviewId]))[0]?.state).toBe(
      'removed',
    );
    expect(await api.count('SELECT count(*) AS n FROM moderation_action WHERE target_id = $1', [a.reviewId])).toBe(1);
    const back = await admin.call('POST', '/api/admin/actions', {
      target_kind: 'review',
      target_id: a.reviewId,
      type: 'restore',
    });
    expect(back.status).toBe(201);
    expect((await api.rows<{ state: string }>('SELECT state FROM review WHERE id = $1', [a.reviewId]))[0]?.state).toBe(
      'visible',
    );
  });

  it('denied: sets the decision and queues the mail', async () => {
    const a = await appealedAction();
    expect(
      (await admin.call('POST', `/api/admin/appeals/${a.appeal}/decision`, { decision: 'appeal_denied' })).status,
    ).toBe(204);
    expect(
      (await api.rows<{ decision: string }>('SELECT decision FROM notice WHERE id = $1', [a.appeal]))[0]?.decision,
    ).toBe('appeal_denied');
    expect(await appealMail(a.appeal)).toBe(1);
    expect((await api.rows<{ state: string }>('SELECT state FROM review WHERE id = $1', [a.reviewId]))[0]?.state).toBe(
      'removed',
    );
  });

  it('a second decision is a 409 and queues no second mail', async () => {
    const a = await appealedAction();
    expect(
      (await admin.call('POST', `/api/admin/appeals/${a.appeal}/decision`, { decision: 'appeal_denied' })).status,
    ).toBe(204);
    const again = await admin.call('POST', `/api/admin/appeals/${a.appeal}/decision`, { decision: 'appeal_granted' });
    expect(again.status).toBe(409);
    expect(ErrorBody.parse(again.body)).toEqual({ error: 'conflict' });
    expect(
      (await api.rows<{ decision: string }>('SELECT decision FROM notice WHERE id = $1', [a.appeal]))[0]?.decision,
    ).toBe('appeal_denied');
    expect(await appealMail(a.appeal)).toBe(1);
  });

  it('a moderator is refused before anything is read; a notice or an unknown id is a 404; a bad body a 400', async () => {
    const a = await appealedAction();
    expect(
      (await mod.call('POST', `/api/admin/appeals/${a.appeal}/decision`, { decision: 'appeal_granted' })).status,
    ).toBe(403);
    expect(
      (await api.rows<{ decision: string | null }>('SELECT decision FROM notice WHERE id = $1', [a.appeal]))[0]
        ?.decision,
    ).toBeNull();
    const plain = await api.notice({ target_id: a.reviewId });
    expect(
      (await admin.call('POST', `/api/admin/appeals/${plain}/decision`, { decision: 'appeal_denied' })).status,
    ).toBe(404);
    expect(
      (await admin.call('POST', `/api/admin/appeals/${randomUUID()}/decision`, { decision: 'appeal_denied' })).status,
    ).toBe(404);
    expect((await admin.call('POST', '/api/admin/appeals/nope/decision', { decision: 'appeal_denied' })).status).toBe(
      400,
    );
    for (const body of [{}, { decision: 'no_action' }, { decision: 'appeal_denied', x: 1 }])
      expect(
        (await admin.call('POST', `/api/admin/appeals/${a.appeal}/decision`, body)).status,
        JSON.stringify(body),
      ).toBe(400);
    // The notice route does not decide an appeal either.
    expect(
      (await admin.call('POST', `/api/admin/notices/${a.appeal}/decision`, { decision: 'no_action' })).status,
    ).toBe(404);
  });

  it('two decisions at once: one 204 and one 409', async () => {
    const a = await appealedAction();
    const other = await api.staff('admin');
    const [x, y] = await Promise.all([
      admin.call('POST', `/api/admin/appeals/${a.appeal}/decision`, { decision: 'appeal_denied' }),
      other.call('POST', `/api/admin/appeals/${a.appeal}/decision`, { decision: 'appeal_granted' }),
    ]);
    expect([x.status, y.status].sort()).toEqual([204, 409]);
    expect(await appealMail(a.appeal)).toBe(1);
  });
});
