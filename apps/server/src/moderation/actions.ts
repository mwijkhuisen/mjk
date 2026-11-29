import { type ActionRequest, SOR_TYPES } from '@mjk/contracts';
import { type Selectable, sql } from 'kysely';
import { banUser } from '../auth/ban.ts';
import type { Db } from '../db/kysely.ts';
import type { ModerationAction } from '../db/types.ts';
import { enqueueMailModeration } from '../mail/payloads.ts';
import { markRemoved } from '../media/remove.ts';
import { MEDIA_PUBLISH_JOB } from '../media/types.ts';
import { enqueueStats } from '../reviews/stats-queue.ts';
import { enqueueIn } from '../worker/queue.ts';

// The moderation core (P3c; A§8 `moderation_action`, A§9 bans, A§12 removal, A§13.1): one action on one target,
// inside the route's transaction. It locks the target row first, checks its state, applies the effect, writes one
// `moderation_action` row and, for a statement of reasons to a member, queues its mail. It writes no `audit_log`
// row (the route writes one per request), and a refusal returns before any write. Every action is by hand
// (`automated` false, owner N5), and never on the actor's own content, profile or account (`self`, P3c security review L1).
// The clock is the database's.

export type Actor = { id: string; role: 'moderator' | 'admin' };
/** A moderator's approval of a pending photo (P3c PR 2): only through `POST /api/admin/media/:id/approve`. */
type ApproveInput = {
  target_kind: 'media';
  target_id: string;
  type: 'approve';
  ground_kind?: undefined;
  ground_ref?: undefined;
  facts?: undefined;
  until?: undefined;
};
export type ActionInput = (ActionRequest | ApproveInput) & { noticeId?: string | null };
export type Refusal = 'not_found' | 'state' | 'staff_target' | 'self' | 'until';
export type ActionOutcome =
  | { ok: true; action: Selectable<ModerationAction>; sameFile: string[] }
  | { ok: false; refusal: Refusal };

/** What an applied effect hands to the action row. */
type Effect = { affected: string | null; removedText?: string | null; sha256?: Buffer };

const refuse = (refusal: Refusal) => ({ ok: false, refusal }) as const;
const isSor = (type: string): boolean => (SOR_TYPES as readonly string[]).includes(type);

export async function takeAction(trx: Db, actor: Actor, input: ActionInput): Promise<ActionOutcome> {
  const until = input.until === undefined ? null : new Date(input.until);
  const effect = await apply(trx, actor, input, until);
  if ('refusal' in effect) return effect;

  const action = await trx
    .insertInto('moderation_action')
    .values({
      target_kind: input.target_kind,
      target_id: input.target_id,
      affected_user_id: effect.affected,
      type: input.type,
      ground_kind: input.ground_kind ?? null,
      ground_ref: input.ground_ref ?? null,
      facts: input.facts ?? null,
      removed_text: effect.removedText ?? null,
      automated: false,
      until,
      actor_id: actor.id,
      notice_id: input.noticeId ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();

  const law = input.ground_kind === 'law';
  let sameFile: string[] = [];
  if (effect.sha256 !== undefined) {
    // After the action row: blocked_hash names it (the foreign key).
    if (law)
      await trx
        .insertInto('blocked_hash')
        .values({ sha256: effect.sha256, reason: input.ground_ref as string, moderation_action_id: action.id })
        .onConflict((oc) => oc.doNothing())
        .execute();
    // The same file under other ids: the moderator removes each with its own statement (the upload check stays
    // neutral, owner N5).
    sameFile = (
      await trx
        .selectFrom('media')
        .select('id')
        .where('sha256', '=', effect.sha256)
        .where('id', '<>', input.target_id)
        .where('state', 'not in', ['removed', 'failed'])
        .orderBy('id')
        .execute()
    ).map((r) => r.id);
  }
  // Owner Q3: a ban, and a removal or rejection under the law, ends the member's trust; a terms removal does not.
  // The hold keeps the automatic rule from promoting the member again; only a moderator's own setting lifts it.
  if (
    effect.affected !== null &&
    (input.type === 'ban' || (law && (input.type === 'remove' || input.type === 'reject')))
  )
    await trx
      .updateTable('app_user')
      .set({ trusted_at: null, trust_hold_at: sql<Date>`now()` })
      .where('id', '=', effect.affected)
      .execute();
  if (effect.affected !== null && isSor(input.type)) await enqueueMailModeration(trx, { mail: 'sor', id: action.id });
  return { ok: true, action, sameFile };
}

/** Locks the target, checks it, and applies the effect; a refusal has written nothing. */
async function apply(
  trx: Db,
  actor: Actor,
  input: ActionInput,
  until: Date | null,
): Promise<Effect | { ok: false; refusal: Refusal }> {
  const id = input.target_id;
  switch (input.target_kind) {
    case 'review': {
      const r = await trx
        .selectFrom('review')
        .select(['state', 'user_id', 'body'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (r === undefined) return refuse('not_found');
      if (r.user_id === actor.id) return refuse('self');
      const remove = input.type === 'remove';
      if (r.state !== (remove ? 'visible' : 'removed')) return refuse('state');
      await trx
        .updateTable('review')
        .set({ state: remove ? 'removed' : 'visible' })
        .where('id', '=', id)
        .execute();
      // A removal takes the photos with it, for good (their objects go); a restore brings back the text only.
      if (remove) {
        const photos = await trx.selectFrom('media').select('id').where('review_id', '=', id).execute();
        await markRemoved(
          trx,
          photos.map((m) => m.id),
        );
      }
      await enqueueStats(trx);
      return { affected: r.user_id, ...(remove ? { removedText: r.body } : {}) };
    }
    case 'media': {
      // The row is deleted by media_delete later, so the hash and the owner are read now.
      const m = await trx
        .selectFrom('media')
        .select(['state', 'sha256', 'user_id', 'review_id', 'decided_by'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (m === undefined) return refuse('not_found');
      if (m.user_id === actor.id) return refuse('self');
      if (input.type === 'approve') {
        // A moderator's approval (P3c PR 2): a photo that waits, on a review, of a member who is still active. The
        // worker's media_publish accepts `decided_by` in place of the owner's trust, then publishes it.
        // A second approval while a media_publish for the photo is queued or running is a 409, not a second job;
        // once that job has failed (or ended without publishing), approving again names the new moderator and
        // queues a new one.
        if (m.state !== 'pending_review' || m.review_id === null) return refuse('state');
        if (m.decided_by !== null) {
          const live = await trx
            .selectFrom('job')
            .select('id')
            .where('kind', '=', MEDIA_PUBLISH_JOB)
            .where(sql<string>`payload->>'media_id'`, '=', id)
            .where('state', 'in', ['queued', 'running'])
            .executeTakeFirst();
          if (live !== undefined) return refuse('state');
        }
        const owner = await trx.selectFrom('app_user').select('status').where('id', '=', m.user_id).executeTakeFirst();
        if (owner?.status !== 'active') return refuse('state');
        await trx.updateTable('media').set({ decided_by: actor.id }).where('id', '=', id).execute();
        await enqueueIn(trx, MEDIA_PUBLISH_JOB, { media_id: id }, {});
        return { affected: m.user_id };
      }
      if (m.state !== (input.type === 'remove' ? 'approved' : 'pending_review')) return refuse('state');
      await markRemoved(trx, [id]);
      return { affected: m.user_id, ...(m.sha256 === null ? {} : { sha256: m.sha256 }) };
    }
    case 'profile': {
      const u = await trx
        .selectFrom('app_user')
        .select(['status', 'profile_restricted_at'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (u === undefined || u.status === 'deleted') return refuse('not_found');
      if (id === actor.id) return refuse('self');
      const restrict = input.type === 'restrict';
      if ((u.profile_restricted_at === null) !== restrict) return refuse('state');
      await trx
        .updateTable('app_user')
        .set({ profile_restricted_at: restrict ? sql<Date>`now()` : null })
        .where('id', '=', id)
        .execute();
      return { affected: id };
    }
    case 'user': {
      const u = await trx
        .selectFrom('app_user')
        .select(['status', 'role', sql<boolean | null>`${until}::timestamptz > now()`.as('until_ok')])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (u === undefined || u.status === 'deleted') return refuse('not_found');
      if (id === actor.id) return refuse('self');
      if (actor.role !== 'admin' && u.role !== 'user') return refuse('staff_target');
      const ban = input.type === 'ban';
      if (u.status !== (ban ? 'active' : 'banned')) return refuse('state');
      if (ban) {
        if (until !== null && u.until_ok !== true) return refuse('until');
        await banUser(trx, { userId: id, until, reason: input.ground_ref as string });
      } else {
        await trx
          .updateTable('app_user')
          .set({ status: 'active', banned_until: null, ban_reason: null })
          .where('id', '=', id)
          .execute();
      }
      return { affected: id };
    }
  }
}
