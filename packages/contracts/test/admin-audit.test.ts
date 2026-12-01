import { describe, expect, it } from 'vitest';
import { AdminAuditItem, AdminAuditList, AdminAuditQuery } from '../src/index.ts';

const at = '2026-11-29T10:00:00Z';
const paths = (
  s: { safeParse: (v: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[] }[] } } },
  v: unknown,
) => {
  const r = s.safeParse(v);
  return r.success ? null : r.error?.issues.map((i) => i.path.join('.'));
};
const item = {
  id: '9007199254740993',
  at,
  actor_handle: null,
  actor_kind: 'admin',
  action: 'invite.create',
  target_kind: 'invite',
  target_id: 'abc',
  detail: { max_uses: 1, days: 14, mailed: false, note: null, who: 'x' },
};

describe('AdminAuditQuery', () => {
  it('defaults the limit and accepts a decimal before up to 19 digits', () => {
    expect(AdminAuditQuery.parse({})).toEqual({ limit: 20 });
    expect(AdminAuditQuery.parse({ before: '9223372036854775807', limit: '50' })).toEqual({
      before: '9223372036854775807',
      limit: 50,
    });
  });
  it('refuses zero, signs, leading zeros, 20 digits, non-digits and numbers', () => {
    for (const before of [
      '0',
      '-5',
      '+5',
      '007',
      '12345678901234567890',
      '9223372036854775808',
      '9999999999999999999',
      '1e3',
      '1.5',
      '',
      ' 5',
    ]) {
      expect(paths(AdminAuditQuery, { before })).toEqual(['before']);
    }
    expect(paths(AdminAuditQuery, { before: 5 })).toEqual(['before']);
    expect(paths(AdminAuditQuery, { limit: '0' })).toEqual(['limit']);
    expect(paths(AdminAuditQuery, { cursor: 'x' })).toEqual(['']);
  });
});

describe('AdminAuditList', () => {
  it('accepts items with scalar details and a next_before', () => {
    expect(paths(AdminAuditList, { items: [item], next_before: '9007199254740993' })).toBeNull();
    expect(paths(AdminAuditList, { items: [], next_before: null })).toBeNull();
  });
  it('refuses a numeric id, nested details, a bad actor kind and unknown keys', () => {
    expect(paths(AdminAuditItem, { ...item, id: 5 })).toEqual(['id']);
    expect(paths(AdminAuditItem, { ...item, detail: { a: { b: 1 } } })).toEqual(['detail.a']);
    expect(paths(AdminAuditItem, { ...item, detail: { a: [1] } })).toEqual(['detail.a']);
    expect(paths(AdminAuditItem, { ...item, actor_kind: 'robot' })).toEqual(['actor_kind']);
    expect(paths(AdminAuditItem, { ...item, at: 'now' })).toEqual(['at']);
    expect(paths(AdminAuditItem, { ...item, ip: '1.2.3.4' })).toEqual(['']);
    expect(paths(AdminAuditList, { items: [], next_before: 7 })).toEqual(['next_before']);
  });
});
