import { MeModeration, SOR_TYPES } from '@mjk/contracts';
import { sql } from 'kysely';
import { statementOf } from '../../moderation/sor.ts';
import type { ApiApp, ApiDeps } from '../app.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { requireMember } from '../middleware/session.ts';
import { sendJson } from '../respond.ts';

// GET /me/moderation (A§13.1, P3c): the member's own statements of reasons, newest first, unpaged (like
// /me/sessions). Keyed on the session's user, so another member's statement never appears. A statement carries its
// appeal reference only while the window is open (the database's clock) and no appeal exists for it. Private, no-store.

export function mountMeModeration(v1: ApiApp, deps: ApiDeps): void {
  const { db, keys } = deps;
  if (keys === undefined) throw new Error('me_moderation_needs_keys');

  v1.get('/me/moderation', async (c) => {
    const session = requireMember(c);
    const rows = await db
      .selectFrom('moderation_action')
      .select([
        'id',
        'created_at',
        'type',
        'target_kind',
        'ground_kind',
        'ground_ref',
        'facts',
        'automated',
        'until',
        sql<Date>`now()`.as('now'),
        sql<boolean>`EXISTS (SELECT 1 FROM notice n WHERE n.category = 'appeal' AND n.target_kind = 'moderation_action'
          AND n.target_id = moderation_action.id)`.as('appealed'),
      ])
      .where('affected_user_id', '=', session.user.id)
      .where('type', 'in', SOR_TYPES)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
    const items = rows.map((r) => statementOf(r, keys, r.now, r.appealed));
    return sendJson(c, MeModeration, { items }, CACHE_PRIVATE);
  });
}
