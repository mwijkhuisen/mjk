import { ActionRequest, ActionResult, type AdminAction, AdminActionList, AdminActionsQuery } from '@mjk/contracts';
import { sql } from 'kysely';
import { writeAudit } from '../../audit.ts';
import type { Db } from '../../db/kysely.ts';
import { type ActionInput, type ActionOutcome, type Actor, takeAction } from '../../moderation/actions.ts';
import { type AdminMount, requireStaff } from '../admin.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';

// The moderation actions (P3c; A§8, A§14): POST /api/admin/actions and GET /api/admin/actions?target=kind:uuid.
// The core (moderation/actions.ts) locks, checks and applies; here each request is one transaction with one
// audit_log row of codes and ids (never the facts), and a refusal throws, which rolls the transaction back.

type ActionRow = Omit<AdminAction, 'until' | 'sor_sent_at' | 'created_at'> & {
  until: Date | null;
  sor_sent_at: Date | null;
  created_at: Date;
};

export function toAdminAction(r: ActionRow): AdminAction {
  return {
    ...r,
    until: r.until?.toISOString() ?? null,
    sor_sent_at: r.sor_sent_at?.toISOString() ?? null,
    created_at: r.created_at.toISOString(),
  };
}

/** The actions matching `cond` (a condition on alias `a`) as `AdminAction`s with both handles, newest first. */
export async function actionsWhere(db: Db, cond: ReturnType<typeof sql>): Promise<AdminAction[]> {
  const rows = await sql<ActionRow>`
    SELECT a.id, a.target_kind, a.target_id, a.type, a.ground_kind, a.ground_ref, a.facts, a.automated, a.until,
           a.notice_id, a.sor_sent_at, a.created_at,
           actor.handle::text AS actor_handle, affected.handle::text AS affected_handle
      FROM moderation_action a
      LEFT JOIN app_user actor ON actor.id = a.actor_id
      LEFT JOIN app_user affected ON affected.id = a.affected_user_id
     WHERE ${cond}
     ORDER BY a.id DESC`.execute(db);
  return rows.rows.map(toAdminAction);
}

/** A core refusal as the route's fixed error; the throw leaves the transaction, so nothing is kept. */
function refusalError(outcome: Extract<ActionOutcome, { ok: false }>): ApiError {
  switch (outcome.refusal) {
    case 'not_found':
      return new ApiError('not_found');
    case 'staff_target':
      return new ApiError('forbidden');
    case 'until':
      return new ApiError('invalid', ['until']);
    default:
      return new ApiError('conflict');
  }
}

/** Takes the action inside `trx` (a refusal throws) and returns it as the answer shape. */
export async function takeActionOrThrow(
  trx: Db,
  actor: Actor,
  input: ActionInput,
): Promise<{ result: ActionResult; actionId: string }> {
  const outcome = await takeAction(trx, actor, input);
  if (!outcome.ok) throw refusalError(outcome);
  const [action] = await actionsWhere(trx, sql`a.id = ${outcome.action.id}::uuid`);
  if (action === undefined) throw new Error('action_missing');
  return { result: { action, same_file: outcome.sameFile }, actionId: outcome.action.id };
}

export const mountActions: AdminMount = (admin, { db }) => {
  admin.post('/actions', async (c) => {
    const staff = requireStaff(c);
    const input = await readJson(c, ActionRequest);
    const actor: Actor = { id: staff.user.id, role: staff.user.role };
    const { result } = await db.transaction().execute(async (trx) => {
      const done = await takeActionOrThrow(trx, actor, input);
      await writeAudit(trx, {
        actorId: actor.id,
        actorKind: actor.role,
        action: `moderation.${input.type}`,
        targetKind: input.target_kind,
        targetId: input.target_id,
        detail: { action_id: done.actionId },
      });
      return done;
    });
    return sendJson(c, ActionResult, result, CACHE_PRIVATE, 201);
  });

  admin.get('/actions', async (c) => {
    requireStaff(c);
    const { target } = parseQuery(c, AdminActionsQuery);
    const [kind, id] = target.split(':') as [string, string];
    const items = await actionsWhere(db, sql`a.target_kind = ${kind} AND a.target_id = ${id}::uuid`);
    return sendJson(c, AdminActionList, { items }, CACHE_PRIVATE);
  });
};
