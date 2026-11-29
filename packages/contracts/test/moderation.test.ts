import { describe, expect, it } from 'vitest';
import {
  APPEAL_WINDOW_DAYS,
  AppealAccepted,
  AppealRequest,
  GROUNDS,
  isGround,
  MeModeration,
  REFERENCE,
  Statement,
} from '../src/index.ts';

const ref = 'A'.repeat(67);
const id = '0194f2c0-0000-7000-8000-000000000001';

describe('grounds', () => {
  it('lists seven per kind', () => {
    expect(GROUNDS.law).toHaveLength(7);
    expect(GROUNDS.terms).toHaveLength(7);
    expect(APPEAL_WINDOW_DAYS).toBe(183);
  });

  it('accepts a ground only under its own kind', () => {
    for (const r of GROUNDS.law) expect(isGround('law', r)).toBe(true);
    for (const r of GROUNDS.terms) expect(isGround('terms', r)).toBe(true);
    expect(isGround('law', 'spam')).toBe(false);
    expect(isGround('terms', 'copyright')).toBe(false);
    expect(isGround('other', 'spam')).toBe(false);
    expect(isGround('law', 'toString')).toBe(false);
  });
});

describe('REFERENCE', () => {
  it('is exactly 67 base64url characters', () => {
    expect(REFERENCE.safeParse(ref).success).toBe(true);
    expect(REFERENCE.safeParse(`${'a-_9'.repeat(16)}abc`).success).toBe(true);
    expect(REFERENCE.safeParse('A'.repeat(66)).success).toBe(false);
    expect(REFERENCE.safeParse('A'.repeat(68)).success).toBe(false);
    expect(REFERENCE.safeParse(`${'A'.repeat(66)}=`).success).toBe(false);
  });
});

describe('AppealRequest', () => {
  const ok = { reference: ref, explanation: 'I disagree.', locale: 'en' };
  it('accepts and normalises', () => {
    expect(AppealRequest.parse({ ...ok, explanation: ' x\r\n ' }).explanation).toBe('x');
  });
  it('refuses a short reference, empty text, 5,001 code points and unknown keys', () => {
    expect(AppealRequest.safeParse({ ...ok, reference: 'A'.repeat(66) }).success).toBe(false);
    expect(AppealRequest.safeParse({ ...ok, explanation: ' ' }).success).toBe(false);
    expect(AppealRequest.safeParse({ ...ok, explanation: 'a'.repeat(5001) }).success).toBe(false);
    expect(AppealRequest.safeParse({ ...ok, x: 1 }).success).toBe(false);
    expect(AppealRequest.safeParse({ ...ok, locale: 'fr' }).success).toBe(false);
  });
  it('AppealAccepted is the empty strict object', () => {
    expect(AppealAccepted.safeParse({}).success).toBe(true);
    expect(AppealAccepted.safeParse({ a: 1 }).success).toBe(false);
  });
});

describe('Statement', () => {
  const s = {
    id,
    created_at: '2026-11-29T10:00:00Z',
    type: 'remove',
    target_kind: 'review',
    ground_kind: 'terms',
    ground_ref: 'spam',
    facts: 'Advertising.',
    automated: false,
    until: null,
    appeal: { reference: ref, until: '2027-05-31T10:00:00Z' },
  };
  it('parses and is strict', () => {
    expect(MeModeration.safeParse({ items: [s, { ...s, facts: null, automated: true, appeal: null }] }).success).toBe(
      true,
    );
    expect(Statement.safeParse({ ...s, x: 1 }).success).toBe(false);
    expect(Statement.safeParse({ ...s, type: 'approve' }).success).toBe(false);
    expect(Statement.safeParse({ ...s, appeal: { reference: 'A', until: s.created_at } }).success).toBe(false);
    expect(MeModeration.safeParse({ items: [], x: 1 }).success).toBe(false);
  });
});
