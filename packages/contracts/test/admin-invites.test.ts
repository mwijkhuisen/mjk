import { describe, expect, it } from 'vitest';
import { AdminInviteCreate, AdminInviteCreated, AdminInviteList, AdminInviteQuery } from '../src/index.ts';

const id = '0194f2c0-0000-7000-8000-000000000001';
const at = '2026-11-29T10:00:00Z';
const paths = (
  s: { safeParse: (v: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[] }[] } } },
  v: unknown,
) => {
  const r = s.safeParse(v);
  return r.success ? null : r.error?.issues.map((i) => i.path.join('.'));
};

describe('AdminInviteCreate', () => {
  it('defaults uses, days and locale', () => {
    expect(AdminInviteCreate.parse({})).toEqual({ uses: 1, days: 14, locale: 'nl' });
  });
  it('accepts every field, normalising the email', () => {
    expect(
      AdminInviteCreate.parse({ uses: 1000, days: 365, email: ' A@Example.NL ', locale: 'en', note: 'beta' }),
    ).toEqual({
      uses: 1000,
      days: 365,
      email: 'a@example.nl',
      locale: 'en',
      note: 'beta',
    });
  });
  it('refuses out-of-range numbers, strings and bad locales', () => {
    expect(paths(AdminInviteCreate, { uses: 0 })).toEqual(['uses']);
    expect(paths(AdminInviteCreate, { uses: 1001 })).toEqual(['uses']);
    expect(paths(AdminInviteCreate, { uses: '2' })).toEqual(['uses']);
    expect(paths(AdminInviteCreate, { days: 0 })).toEqual(['days']);
    expect(paths(AdminInviteCreate, { days: 366 })).toEqual(['days']);
    expect(paths(AdminInviteCreate, { locale: 'de' })).toEqual(['locale']);
    expect(paths(AdminInviteCreate, { email: 'not an email' })).toEqual(['email']);
    expect(paths(AdminInviteCreate, { code: 'x' })).toEqual(['']);
  });
  it('refuses a note with @, a control or bidi character, or a bad length', () => {
    expect(paths(AdminInviteCreate, { note: 'mail jan@x.nl' })).toEqual(['note']);
    expect(paths(AdminInviteCreate, { note: 'a\nb' })).toEqual(['note']);
    expect(paths(AdminInviteCreate, { note: 'a‮b' })).toEqual(['note']);
    expect(paths(AdminInviteCreate, { note: 'a b' })).toEqual(['note']);
    expect(paths(AdminInviteCreate, { note: 'a​b' })).toEqual(['note']);
    expect(paths(AdminInviteCreate, { note: '' })).toEqual(['note']);
    expect(paths(AdminInviteCreate, { note: 'x'.repeat(201) })).toEqual(['note']);
    expect(paths(AdminInviteCreate, { note: 'x'.repeat(200) })).toBeNull();
  });
});

describe('invite answers', () => {
  const item = {
    id,
    note: null,
    max_uses: 1,
    uses: 0,
    expires_at: at,
    created_at: at,
    created_by_handle: null,
    state: 'open',
  };
  it('accepts a created invite and a list', () => {
    expect(paths(AdminInviteCreated, { id, code: 'abc', expires_at: at, max_uses: 3 })).toBeNull();
    expect(paths(AdminInviteList, { items: [item, { ...item, state: 'expired' }], next_cursor: 'c1' })).toBeNull();
  });
  it('refuses a bad state, negative uses, a missing code and unknown keys', () => {
    expect(paths(AdminInviteList, { items: [{ ...item, state: 'revoked' }], next_cursor: null })).toEqual([
      'items.0.state',
    ]);
    expect(paths(AdminInviteList, { items: [{ ...item, uses: -1 }], next_cursor: null })).toEqual(['items.0.uses']);
    expect(paths(AdminInviteCreated, { id, expires_at: at, max_uses: 3 })).toEqual(['code']);
    expect(paths(AdminInviteCreated, { id, code: 'abc', expires_at: at, max_uses: 0 })).toEqual(['max_uses']);
    expect(paths(AdminInviteList, { items: [{ ...item, code: 'x' }], next_cursor: null })).toEqual(['items.0']);
  });
  it('takes a cursor query of strings', () => {
    expect(AdminInviteQuery.parse({ limit: '5' })).toEqual({ limit: 5 });
    expect(paths(AdminInviteQuery, { cursor: '!' })).toEqual(['cursor']);
  });
});
