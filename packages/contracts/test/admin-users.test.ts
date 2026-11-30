import { describe, expect, it } from 'vitest';
import { AdminUserDetail, AdminUserList, AdminUserPatch, AdminUserQuery } from '../src/index.ts';

const id = '0194f2c0-0000-7000-8000-000000000001';
const at = '2026-11-29T10:00:00Z';
const paths = (
  s: { safeParse: (v: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[] }[] } } },
  v: unknown,
) => {
  const r = s.safeParse(v);
  return r.success ? null : r.error?.issues.map((i) => i.path.join('.'));
};
const detail = {
  id,
  handle: 'jan_1',
  display_name: null,
  email: null,
  role: 'user',
  status: 'active',
  banned_until: null,
  ban_reason: null,
  trusted_at: null,
  trust_hold_at: null,
  profile_restricted_at: null,
  created_at: at,
  approved_photos: 0,
  pending_photos: 1,
  reviews: 2,
  actions: [],
};

describe('AdminUserQuery', () => {
  it('accepts a handle and an email, trimmed', () => {
    expect(AdminUserQuery.parse({ q: ' jan_1 ' })).toEqual({ q: 'jan_1' });
    expect(AdminUserQuery.parse({ q: 'Jan@Example.nl ' }).q).toBe('Jan@Example.nl');
  });
  it('refuses free text, control characters, empty and long values', () => {
    expect(paths(AdminUserQuery, { q: 'jan de vries' })).toEqual(['q']);
    expect(paths(AdminUserQuery, { q: 'ab' })).toEqual(['q']);
    expect(paths(AdminUserQuery, { q: 'jan\n_1' })).toEqual(['q', 'q']);
    expect(AdminUserQuery.parse({ q: 'jan_1\n' })).toEqual({ q: 'jan_1' });
    expect(paths(AdminUserQuery, { q: 'a\u0000b@example.nl' })).toEqual(['q', 'q']);
    expect(paths(AdminUserQuery, { q: '   ' })).toContain('q');
    expect(paths(AdminUserQuery, { q: `${'a'.repeat(250)}@x.nl` })).toEqual(['q']);
    expect(paths(AdminUserQuery, {})).toEqual(['q']);
    expect(paths(AdminUserQuery, { q: 'jan_1', x: 1 })).toEqual(['']);
  });
});

describe('AdminUserList and AdminUserDetail', () => {
  it('holds at most one summary', () => {
    const s = { id, handle: 'jan_1', display_name: 'Jan', role: 'admin', status: 'banned' };
    expect(paths(AdminUserList, { items: [s] })).toBeNull();
    expect(paths(AdminUserList, { items: [] })).toBeNull();
    expect(paths(AdminUserList, { items: [s, s] })).toEqual(['items']);
    expect(paths(AdminUserList, { items: [{ ...s, status: 'gone' }] })).toEqual(['items.0.status']);
  });
  it('accepts a detail and refuses negative counts, bad roles and unknown keys', () => {
    expect(paths(AdminUserDetail, detail)).toBeNull();
    expect(paths(AdminUserDetail, { ...detail, email: 'a@b.nl', trusted_at: at })).toBeNull();
    expect(paths(AdminUserDetail, { ...detail, reviews: -1 })).toEqual(['reviews']);
    expect(paths(AdminUserDetail, { ...detail, role: 'root' })).toEqual(['role']);
    expect(paths(AdminUserDetail, { ...detail, created_at: 'yesterday' })).toEqual(['created_at']);
    expect(paths(AdminUserDetail, { ...detail, password_hash: 'x' })).toEqual(['']);
    expect(paths(AdminUserDetail, { ...detail, actions: Array(21).fill({}) })).toContain('actions');
  });
});

describe('AdminUserPatch', () => {
  it('accepts exactly one field', () => {
    expect(paths(AdminUserPatch, { role: 'moderator' })).toBeNull();
    expect(paths(AdminUserPatch, { trusted: false })).toBeNull();
  });
  it('refuses none, both, a bad value and an unknown key', () => {
    expect(paths(AdminUserPatch, {})).toEqual(['role']);
    expect(paths(AdminUserPatch, { role: 'admin', trusted: true })).toEqual(['role']);
    expect(paths(AdminUserPatch, { role: 'owner' })).toEqual(['role']);
    expect(paths(AdminUserPatch, { trusted: 'yes' })).toEqual(['trusted']);
    expect(paths(AdminUserPatch, { status: 'banned' })).toContain('');
  });
});
