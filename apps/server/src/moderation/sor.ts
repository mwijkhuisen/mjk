import { SOR_TYPES, Statement } from '@mjk/contracts';
import type { Selectable } from 'kysely';
import type { AppKeys } from '../auth/keys.ts';
import type { ModerationAction } from '../db/types.ts';
import { appealOpen, appealUntil, signReference } from './reference.ts';

// The statement of reasons (A§13.1, DSA art. 17) of one action, for `GET /me/moderation` and the worker's SoR mail.
// Built from the action row alone, never from its target, which media_delete may already have deleted. The row
// is the columns mjk_worker may read (no removed_text, no actor).

export type StatementRow = Pick<
  Selectable<ModerationAction>,
  'id' | 'created_at' | 'type' | 'target_kind' | 'ground_kind' | 'ground_ref' | 'facts' | 'automated' | 'until'
>;

/** The statement; `appeal` while the window is open and the action has not been appealed. Throws on a non-SoR row. */
export function statementOf(row: StatementRow, keys: AppKeys, now: Date, appealed: boolean): Statement {
  if (!(SOR_TYPES as readonly string[]).includes(row.type)) throw new Error('statement_not_sor');
  return Statement.parse({
    id: row.id,
    created_at: row.created_at.toISOString(),
    type: row.type,
    target_kind: row.target_kind,
    ground_kind: row.ground_kind,
    ground_ref: row.ground_ref,
    facts: row.facts,
    automated: row.automated,
    until: row.until === null ? null : row.until.toISOString(),
    appeal:
      appealOpen(row.created_at, now) && !appealed
        ? { reference: signReference(keys, 'action', row.id), until: appealUntil(row.created_at).toISOString() }
        : null,
  });
}
