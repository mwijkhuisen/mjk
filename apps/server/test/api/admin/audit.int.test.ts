import { randomUUID } from 'node:crypto';
import { ActionResult } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c WP1.6: exactly one audit_log row per successful mutating request, in the request's own transaction, with
// fixed codes and ids only; none for a refused request and none for a GET (A§8, invariant 8).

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

const FACTS = 'Reclame voor een webwinkel, uniek-feit-123.';
const TERMS = { ground_kind: 'terms', ground_ref: 'spam', facts: FACTS } as const;
const EXPLANATION = 'Uniek-uitleg-456 over deze review.';

type Audit = {
  actor_id: string;
  actor_kind: string;
  action: string;
  target_kind: string;
  target_id: string;
  detail: Record<string, unknown>;
};
const total = () => api.count('SELECT count(*) AS n FROM audit_log');
const audits = () =>
  api.rows<Audit>('SELECT actor_id, actor_kind, action, target_kind, target_id, detail FROM audit_log ORDER BY at, id');

/** Runs `go` and returns the audit rows it added. */
async function added<T>(go: () => Promise<T>): Promise<{ result: T; rows: Audit[] }> {
  const before = await total();
  const result = await go();
  return { result, rows: (await audits()).slice(before) };
}

describe('POST /actions', () => {
  it.each([
    ['review', 'remove', 'restore'],
    ['profile', 'restrict', 'restore'],
    ['user', 'ban', 'unban'],
  ] as const)('%s: one row for %s and one for %s, each with the action id', async (kind, type, undo) => {
    const r = await api.review();
    const target = kind === 'review' ? r.reviewId : r.userId;
    const first = await added(() =>
      mod.call('POST', '/api/admin/actions', { target_kind: kind, target_id: target, type, ...TERMS }),
    );
    expect(first.result.status).toBe(201);
    const actionId = ActionResult.parse(first.result.body).action.id;
    expect(first.rows).toEqual([
      {
        actor_id: mod.id,
        actor_kind: 'moderator',
        action: `moderation.${type}`,
        target_kind: kind,
        target_id: target,
        detail: { action_id: actionId },
      },
    ]);
    const second = await added(() =>
      admin.call('POST', '/api/admin/actions', { target_kind: kind, target_id: target, type: undo }),
    );
    expect(second.result.status).toBe(201);
    expect(second.rows).toEqual([
      {
        actor_id: admin.id,
        actor_kind: 'admin',
        action: `moderation.${undo}`,
        target_kind: kind,
        target_id: target,
        detail: { action_id: ActionResult.parse(second.result.body).action.id },
      },
    ]);
  });

  it('a photo: one row for reject and one for remove', async () => {
    const r = await api.review();
    const pending = await api.photo(r.userId, r.museumId, r.reviewId, 'pending_review');
    const live = await api.photo(r.userId, r.museumId, r.reviewId, 'approved');
    for (const [id, type] of [
      [pending, 'reject'],
      [live, 'remove'],
    ] as const) {
      const { result, rows } = await added(() =>
        mod.call('POST', '/api/admin/actions', { target_kind: 'media', target_id: id, type, ...TERMS }),
      );
      expect(result.status).toBe(201);
      expect(rows).toEqual([
        {
          actor_id: mod.id,
          actor_kind: 'moderator',
          action: `moderation.${type}`,
          target_kind: 'media',
          target_id: id,
          detail: { action_id: ActionResult.parse(result.body).action.id },
        },
      ]);
    }
  });

  it('every refusal leaves no row', async () => {
    const r = await api.review();
    const other = await api.staff('moderator');
    const until = new Date(Date.now() - 3_600_000).toISOString();
    const cases: Array<[number, unknown]> = [
      [404, { target_kind: 'review', target_id: randomUUID(), type: 'remove', ...TERMS }],
      [409, { target_kind: 'review', target_id: r.reviewId, type: 'restore' }],
      [403, { target_kind: 'user', target_id: other.id, type: 'ban', ...TERMS }],
      [409, { target_kind: 'user', target_id: mod.id, type: 'ban', ...TERMS }],
      [422, { target_kind: 'user', target_id: r.userId, type: 'ban', until, ...TERMS }],
      [400, { target_kind: 'review', target_id: r.reviewId, type: 'remove' }],
    ];
    for (const [status, body] of cases) {
      const { result, rows } = await added(() => mod.call('POST', '/api/admin/actions', body));
      expect(result.status, JSON.stringify(body)).toBe(status);
      expect(rows).toEqual([]);
    }
  });
});

describe('POST /notices/:id/decision', () => {
  it('no_action and action_taken: one notice.decide row each, with codes and ids only', async () => {
    const r = await api.review();
    const quiet = await api.notice({ target_id: r.reviewId, explanation: EXPLANATION });
    const a = await added(() => mod.call('POST', `/api/admin/notices/${quiet}/decision`, { decision: 'no_action' }));
    expect(a.result.status).toBe(204);
    expect(a.rows).toEqual([
      {
        actor_id: mod.id,
        actor_kind: 'moderator',
        action: 'notice.decide',
        target_kind: 'notice',
        target_id: quiet,
        detail: { decision: 'no_action', action_id: null },
      },
    ]);

    const loud = await api.notice({ target_id: r.reviewId, explanation: EXPLANATION });
    const b = await added(() =>
      admin.call('POST', `/api/admin/notices/${loud}/decision`, {
        decision: 'action_taken',
        action: { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS },
      }),
    );
    expect(b.result.status).toBe(200);
    // One row for the request, not one for the notice and one for the action.
    expect(b.rows).toEqual([
      {
        actor_id: admin.id,
        actor_kind: 'admin',
        action: 'notice.decide',
        target_kind: 'notice',
        target_id: loud,
        detail: { decision: 'action_taken', action_id: ActionResult.parse(b.result.body).action.id },
      },
    ]);
  });

  it('every refusal leaves no row', async () => {
    const r = await api.review();
    const id = await api.notice({ target_id: r.reviewId });
    expect((await mod.call('POST', `/api/admin/notices/${id}/decision`, { decision: 'no_action' })).status).toBe(204);
    const appeal = await api.notice({ target_kind: 'notice', target_id: id, category: 'appeal' });
    const open = await api.notice({ target_id: r.reviewId });
    await api.p.owner.query(`UPDATE review SET state = 'removed' WHERE id = $1`, [r.reviewId]);
    const cases: Array<[number, string, unknown]> = [
      [409, id, { decision: 'no_action' }],
      [404, randomUUID(), { decision: 'no_action' }],
      [404, appeal, { decision: 'no_action' }],
      [400, open, { decision: 'nope' }],
      [
        409,
        open,
        {
          decision: 'action_taken',
          action: { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS },
        },
      ],
    ];
    for (const [status, nid, body] of cases) {
      const { result, rows } = await added(() => mod.call('POST', `/api/admin/notices/${nid}/decision`, body));
      expect(result.status, JSON.stringify(body)).toBe(status);
      expect(rows).toEqual([]);
    }
  });
});

describe('POST /appeals/:id/decision', () => {
  it('one appeal.decide row; none for a refusal', async () => {
    const appeal = await api.notice({
      target_kind: 'moderation_action',
      target_id: randomUUID(),
      category: 'appeal',
      explanation: EXPLANATION,
    });
    const refused = await added(() =>
      mod.call('POST', `/api/admin/appeals/${appeal}/decision`, { decision: 'appeal_denied' }),
    );
    expect([refused.result.status, refused.rows]).toEqual([403, []]);
    const ok = await added(() =>
      admin.call('POST', `/api/admin/appeals/${appeal}/decision`, { decision: 'appeal_granted' }),
    );
    expect(ok.result.status).toBe(204);
    expect(ok.rows).toEqual([
      {
        actor_id: admin.id,
        actor_kind: 'admin',
        action: 'appeal.decide',
        target_kind: 'notice',
        target_id: appeal,
        detail: { decision: 'appeal_granted' },
      },
    ]);
    const again = await added(() =>
      admin.call('POST', `/api/admin/appeals/${appeal}/decision`, { decision: 'appeal_denied' }),
    );
    expect([again.result.status, again.rows]).toEqual([409, []]);
  });
});

describe('reads and free text', () => {
  it('no GET writes a row', async () => {
    const r = await api.review();
    const id = await api.notice({ target_id: r.reviewId });
    await api.notice({ target_kind: 'notice', target_id: id, category: 'appeal' });
    const { result, rows } = await added(async () => [
      await mod.call('GET', '/api/admin/notices'),
      await mod.call('GET', `/api/admin/notices/${id}`),
      await mod.call('GET', '/api/admin/actions', undefined, { query: `target=review:${r.reviewId}` }),
      await admin.call('GET', '/api/admin/appeals'),
      await admin.call('GET', '/api/admin/me'),
    ]);
    expect(result.map((x) => x.status)).toEqual([200, 200, 200, 200, 200]);
    expect(rows).toEqual([]);
  });

  it('no audit row anywhere holds the facts, an explanation, a name or an address', async () => {
    const rows = await api.rows<{ t: string }>(`SELECT row_to_json(a)::text AS t FROM audit_log a`);
    expect(rows.length).toBeGreaterThan(0);
    for (const { t } of rows) {
      expect(t).not.toContain('uniek-');
      expect(t).not.toContain('Uniek-');
      expect(t).not.toContain('@');
      expect(t).not.toContain('A. Melder');
    }
    for (const row of await audits())
      for (const v of Object.values(row.detail))
        expect(['string', 'number', 'boolean'].includes(typeof v) || v === null).toBe(true);
  });
});
