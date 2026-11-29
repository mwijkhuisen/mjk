import { describe, expect, it } from 'vitest';
import { AdminPosting, AdminPostingPut } from '../src/index.ts';

const paths = (
  s: { safeParse: (v: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[] }[] } } },
  v: unknown,
) => {
  const r = s.safeParse(v);
  return r.success ? null : r.error?.issues.map((i) => i.path.join('.'));
};

describe('AdminPosting', () => {
  it('accepts the untouched row and a changed one', () => {
    expect(paths(AdminPosting, { state: 'open', changed_at: null, changed_by_handle: null })).toBeNull();
    expect(
      paths(AdminPosting, { state: 'paused', changed_at: '2026-11-29T10:00:00Z', changed_by_handle: 'owner' }),
    ).toBeNull();
  });
  it('refuses another state, a bad date and a missing key', () => {
    expect(paths(AdminPosting, { state: 'closed', changed_at: null, changed_by_handle: null })).toEqual(['state']);
    expect(paths(AdminPosting, { state: 'open', changed_at: 'x', changed_by_handle: null })).toEqual(['changed_at']);
    expect(paths(AdminPosting, { state: 'open', changed_at: null })).toEqual(['changed_by_handle']);
  });
});

describe('AdminPostingPut', () => {
  it('takes exactly a state', () => {
    expect(paths(AdminPostingPut, { state: 'paused' })).toBeNull();
    expect(paths(AdminPostingPut, {})).toEqual(['state']);
    expect(paths(AdminPostingPut, { state: 'pause' })).toEqual(['state']);
    expect(paths(AdminPostingPut, { state: 'open', reason: 'x' })).toEqual(['']);
  });
});
