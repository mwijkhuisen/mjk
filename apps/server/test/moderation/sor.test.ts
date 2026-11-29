import { SOR_TYPES, Statement } from '@mjk/contracts';
import { describe, expect, it } from 'vitest';
import { appealUntil, verifyReference } from '../../src/moderation/reference.ts';
import { type StatementRow, statementOf } from '../../src/moderation/sor.ts';
import { makeTestKeys } from '../auth/test-keys.ts';

const keys = makeTestKeys();
const ID = '019a6b2e-7c3d-7f00-8a1b-2c3d4e5f6a7b';
const AT = new Date('2026-12-01T10:00:00.000Z');
const TARGET = { reject: 'media', remove: 'review', restrict: 'profile', ban: 'user' } as const;

const row = (o: Partial<StatementRow> = {}): StatementRow => ({
  id: ID,
  created_at: AT,
  type: 'remove',
  target_kind: 'review',
  ground_kind: 'terms',
  ground_ref: 'spam',
  facts: 'Reclame voor een webwinkel.',
  automated: false,
  until: null,
  ...o,
});

describe('statementOf', () => {
  it('builds each SoR type from the row alone, with a reference that verifies to the action', () => {
    for (const type of SOR_TYPES) {
      const until = type === 'ban' ? new Date('2027-01-01T00:00:00.000Z') : null;
      const s = statementOf(row({ type, target_kind: TARGET[type], until }), keys, AT, false);
      expect(Statement.parse(s)).toEqual(s);
      expect(s).toEqual({
        id: ID,
        created_at: '2026-12-01T10:00:00.000Z',
        type,
        target_kind: TARGET[type],
        ground_kind: 'terms',
        ground_ref: 'spam',
        facts: 'Reclame voor een webwinkel.',
        automated: false,
        until: until === null ? null : '2027-01-01T00:00:00.000Z',
        appeal: { reference: expect.any(String), until: appealUntil(AT).toISOString() },
      });
      expect(verifyReference(keys, s.appeal?.reference as string)).toEqual({ kind: 'action', id: ID });
    }
  });

  it('a law ground and an automated action without facts', () => {
    const s = statementOf(
      row({ ground_kind: 'law', ground_ref: 'csam', facts: null, automated: true }),
      keys,
      AT,
      false,
    );
    expect(s).toMatchObject({ ground_kind: 'law', ground_ref: 'csam', facts: null, automated: true });
  });

  it('offers the appeal until one ms before the window closes, then not; never once appealed', () => {
    const end = appealUntil(AT).getTime();
    expect(statementOf(row(), keys, new Date(end - 1), false).appeal).not.toBeNull();
    expect(statementOf(row(), keys, new Date(end), false).appeal).toBeNull();
    expect(statementOf(row(), keys, new Date(end + 86_400_000), false).appeal).toBeNull();
    expect(statementOf(row(), keys, AT, true).appeal).toBeNull();
    expect(Statement.parse(statementOf(row(), keys, new Date(end), false))).toMatchObject({ appeal: null });
  });

  it('throws on an action that carries no statement', () => {
    for (const type of ['approve', 'restore', 'unban'])
      expect(() =>
        statementOf(row({ type, ground_kind: null, ground_ref: null, facts: null }), keys, AT, false),
      ).toThrow('statement_not_sor');
  });
});
