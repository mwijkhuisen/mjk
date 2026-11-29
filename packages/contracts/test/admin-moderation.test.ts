import { describe, expect, it } from 'vitest';
import {
  ActionRequest,
  AdminActionsQuery,
  AdminAppealList,
  AdminNoticeDetail,
  AdminNoticesQuery,
  AdminTarget,
  AppealDecisionRequest,
  NoticeDecisionRequest,
} from '../src/index.ts';

const id = '0194f2c0-0000-7000-8000-000000000001';
const at = '2026-11-29T10:00:00Z';
const paths = (r: unknown) => {
  const p = ActionRequest.safeParse(r);
  return p.success ? null : p.error.issues.map((i) => i.path.join('.'));
};
const rm = {
  target_kind: 'review',
  target_id: id,
  type: 'remove',
  ground_kind: 'law',
  ground_ref: 'copyright',
  facts: 'Not theirs.',
};

describe('ActionRequest', () => {
  it('accepts every fitting statement action', () => {
    expect(paths(rm)).toBeNull();
    expect(paths({ ...rm, target_kind: 'media', type: 'reject' })).toBeNull();
    expect(paths({ ...rm, target_kind: 'media' })).toBeNull();
    expect(
      paths({ ...rm, target_kind: 'profile', type: 'restrict', ground_kind: 'terms', ground_ref: 'spam' }),
    ).toBeNull();
    expect(paths({ ...rm, target_kind: 'user', type: 'ban', until: at })).toBeNull();
    expect(paths({ ...rm, target_kind: 'user', type: 'ban' })).toBeNull();
  });

  it('accepts restore and unban only without statement fields', () => {
    expect(paths({ target_kind: 'review', target_id: id, type: 'restore' })).toBeNull();
    expect(paths({ target_kind: 'profile', target_id: id, type: 'restore' })).toBeNull();
    expect(paths({ target_kind: 'user', target_id: id, type: 'unban' })).toBeNull();
    expect(
      paths({
        target_kind: 'user',
        target_id: id,
        type: 'unban',
        ground_kind: 'law',
        ground_ref: 'privacy',
        facts: 'x',
      }),
    ).toEqual(['ground_kind', 'ground_ref', 'facts']);
  });

  it('needs ground_kind, a valid ground_ref and facts for a statement type', () => {
    const { ground_kind: _k, ground_ref: _r, facts: _f, ...bare } = rm;
    expect(paths(bare)).toEqual(['ground_kind', 'ground_ref', 'facts']);
    expect(paths({ ...bare, ground_kind: 'law' })).toEqual(['ground_ref', 'facts']);
    expect(paths({ ...rm, ground_ref: 'spam' })).toEqual(['ground_ref']);
    expect(paths({ ...rm, ground_kind: 'terms' })).toEqual(['ground_ref']);
    expect(paths({ ...rm, facts: ' ' })).toEqual(['facts']);
    expect(paths({ ...rm, facts: 'a'.repeat(2001) })).toEqual(['facts']);
    expect(paths({ ...rm, facts: 'a'.repeat(2000) })).toBeNull();
  });

  it('allows until only with ban', () => {
    expect(paths({ ...rm, until: at })).toEqual(['until']);
    expect(paths({ target_kind: 'user', target_id: id, type: 'unban', until: at })).toEqual(['until']);
    expect(paths({ ...rm, target_kind: 'user', type: 'ban', until: 'tomorrow' })).toEqual(['until']);
  });

  it('refuses a type that does not fit the target, approve and unknown keys', () => {
    expect(paths({ ...rm, target_kind: 'profile' })).toEqual(['type']);
    expect(paths({ ...rm, target_kind: 'user' })).toEqual(['type']);
    expect(
      paths({
        ...rm,
        target_kind: 'media',
        type: 'restore',
        ground_kind: undefined,
        ground_ref: undefined,
        facts: undefined,
      }),
    ).toEqual(['type']);
    expect(paths({ ...rm, type: 'ban' })).toEqual(['type']);
    expect(paths({ ...rm, type: 'approve' })).toEqual(['type']);
    expect(paths({ ...rm, x: 1 })).not.toBeNull();
    expect(paths({ ...rm, target_id: 'maria' })).toEqual(['target_id']);
  });
});

describe('NoticeDecisionRequest', () => {
  it('takes no_action alone or action_taken with a valid action', () => {
    expect(NoticeDecisionRequest.safeParse({ decision: 'no_action' }).success).toBe(true);
    expect(NoticeDecisionRequest.safeParse({ decision: 'no_action', action: rm }).success).toBe(false);
    expect(NoticeDecisionRequest.safeParse({ decision: 'action_taken', action: rm }).success).toBe(true);
    expect(NoticeDecisionRequest.safeParse({ decision: 'action_taken' }).success).toBe(false);
    const bad = NoticeDecisionRequest.safeParse({ decision: 'action_taken', action: { ...rm, facts: undefined } });
    expect(bad.success ? null : bad.error.issues.map((i) => i.path.join('.'))).toEqual(['action.facts']);
  });

  it('takes action_taken with the id of an action already taken, never with both or a bad id', () => {
    const action_id = '0192f3a0-0000-7000-8000-0000000000aa';
    const ok = NoticeDecisionRequest.safeParse({ decision: 'action_taken', action_id });
    expect(ok.success && ok.data).toEqual({ decision: 'action_taken', action_id });
    const paths = (v: unknown) => {
      const r = NoticeDecisionRequest.safeParse(v);
      return r.success ? null : r.error.issues.map((i) => i.path.join('.'));
    };
    expect(paths({ decision: 'action_taken', action: rm, action_id })).toEqual(['action']);
    expect(paths({ decision: 'action_taken' })).toEqual(['action']);
    expect(paths({ decision: 'action_taken', action_id: 'not-a-uuid' })).toEqual(['action_id']);
    expect(paths({ decision: 'no_action', action_id })).not.toBeNull();
    expect(paths({ decision: 'action_taken', action_id, x: 1 })).not.toBeNull();
  });
});

describe('queries', () => {
  it('AdminNoticesQuery defaults to open and 20 and refuses unknown keys', () => {
    expect(AdminNoticesQuery.parse({})).toEqual({ state: 'open', limit: 20 });
    expect(AdminNoticesQuery.parse({ state: 'decided', limit: '50', cursor: 'abc_-' })).toEqual({
      state: 'decided',
      limit: 50,
      cursor: 'abc_-',
    });
    expect(AdminNoticesQuery.safeParse({ limit: '51' }).success).toBe(false);
    expect(AdminNoticesQuery.safeParse({ limit: '0' }).success).toBe(false);
    expect(AdminNoticesQuery.safeParse({ state: 'all' }).success).toBe(false);
    expect(AdminNoticesQuery.safeParse({ x: '1' }).success).toBe(false);
  });

  it('AdminActionsQuery wants kind:uuid', () => {
    for (const k of ['review', 'media', 'profile', 'user'])
      expect(AdminActionsQuery.safeParse({ target: `${k}:${id}` }).success).toBe(true);
    expect(AdminActionsQuery.safeParse({ target: `thing:${id}` }).success).toBe(false);
    expect(AdminActionsQuery.safeParse({ target: 'review:maria' }).success).toBe(false);
    expect(AdminActionsQuery.safeParse({ target: `Review:${id}` }).success).toBe(false);
    expect(AdminActionsQuery.safeParse({ target: `review:${id.toUpperCase()}` }).success).toBe(false);
    expect(AdminActionsQuery.safeParse({ target: `review:${id}`, x: 1 }).success).toBe(false);
  });

  it('AppealDecisionRequest is strict', () => {
    expect(AppealDecisionRequest.safeParse({ decision: 'appeal_granted' }).success).toBe(true);
    expect(AppealDecisionRequest.safeParse({ decision: 'no_action' }).success).toBe(false);
    expect(AppealDecisionRequest.safeParse({ decision: 'appeal_denied', x: 1 }).success).toBe(false);
  });
});

describe('answers', () => {
  const item = {
    id,
    category: 'privacy',
    target_kind: 'profile',
    target_id: id,
    received_at: at,
    age_s: 0,
    urgent: false,
    runbook: null,
    decision: null,
  };
  it('parses each target kind and refuses unknown ones', () => {
    expect(AdminTarget.safeParse({ kind: 'gone' }).success).toBe(true);
    expect(AdminTarget.safeParse({ kind: 'gone', x: 1 }).success).toBe(false);
    expect(
      AdminTarget.safeParse({ kind: 'profile', user_id: id, handle: 'maria_1', display_name: null, restricted: false })
        .success,
    ).toBe(true);
    expect(AdminTarget.safeParse({ kind: 'user' }).success).toBe(false);
  });

  it('parses a notice detail and an appeal list', () => {
    const d = {
      ...item,
      explanation: 'x',
      notifier_name: null,
      notifier_email: null,
      locale: 'nl',
      decided_at: null,
      target: { kind: 'gone' },
      actions: [],
    };
    expect(AdminNoticeDetail.safeParse(d).success).toBe(true);
    expect(AdminNoticeDetail.safeParse({ ...d, age_s: -1 }).success).toBe(false);
    expect(AdminNoticeDetail.safeParse({ ...d, target_id: 'maria_1' }).success).toBe(false);
    expect(AdminNoticeDetail.safeParse({ ...d, decision: 'appeal_granted' }).success).toBe(false);
    const a = {
      id,
      target_kind: 'notice',
      target_id: id,
      explanation: 'x',
      received_at: at,
      age_s: 5,
      decision: null,
      decided_at: null,
      original: item,
    };
    expect(AdminAppealList.safeParse({ items: [a, { ...a, original: null }], next_cursor: null }).success).toBe(true);
    expect(AdminAppealList.safeParse({ items: [{ ...a, target_kind: 'review' }], next_cursor: null }).success).toBe(
      false,
    );
  });
});
