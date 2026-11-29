import { z } from 'zod';
import { Handle, Locale } from '../auth.ts';
import { Cursor, IsoDateTime } from '../common.ts';
import { ACTION_TARGETS, ACTION_TYPES, GROUND_KINDS, isGround, reasonText, SOR_TYPES } from '../moderation.ts';
import { Limit } from '../queries.ts';
import { REPORT_CATEGORIES, REPORT_TARGET_KINDS } from '../reports.ts';

// The admin moderation API (P3c): the notice queue, the actions and the appeals.

export const AdminNoticesQuery = z.strictObject({
  state: z.enum(['open', 'decided']).prefault('open'),
  cursor: Cursor.optional(),
  limit: Limit,
});
export type AdminNoticesQuery = z.infer<typeof AdminNoticesQuery>;
export const AdminAppealsQuery = AdminNoticesQuery;
export type AdminAppealsQuery = AdminNoticesQuery;

export const AdminNoticeListItem = z.strictObject({
  id: z.uuid(),
  category: z.enum(REPORT_CATEGORIES),
  target_kind: z.enum(REPORT_TARGET_KINDS),
  target_id: z.uuid(),
  received_at: IsoDateTime,
  age_s: z.int().min(0),
  urgent: z.boolean(),
  runbook: z.enum(['art18', 'csam']).nullable(),
  decision: z.enum(['action_taken', 'no_action']).nullable(),
});
export type AdminNoticeListItem = z.infer<typeof AdminNoticeListItem>;
export const AdminNoticeList = z.strictObject({ items: z.array(AdminNoticeListItem), next_cursor: Cursor.nullable() });
export type AdminNoticeList = z.infer<typeof AdminNoticeList>;

export const AdminTarget = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('review'),
    id: z.uuid(),
    state: z.enum(['visible', 'removed']),
    museum_id: z.uuid(),
    museum_name: z.string(),
    /** The author's user id, the target of a ban (null for a former member's review). */
    user_id: z.uuid().nullable(),
    author_handle: Handle.nullable(),
    rating: z.int().min(1).max(5),
    body: z.string().nullable(),
    /** The version in force when the notice came in; null when it equals `body`. */
    reported_body: z.string().nullable(),
    edited_after_notice: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('media'),
    id: z.uuid(),
    state: z.string().max(40),
    review_id: z.uuid().nullable(),
    /** The uploader's user id, the target of a ban. */
    user_id: z.uuid(),
    public_key: z.string().nullable(),
    width: z.int().nullable(),
    height: z.int().nullable(),
  }),
  z.strictObject({
    kind: z.literal('profile'),
    /** The member's user id, the target of a ban. */
    user_id: z.uuid(),
    handle: Handle,
    display_name: z.string().nullable(),
    restricted: z.boolean(),
  }),
  z.strictObject({ kind: z.literal('gone') }),
]);
export type AdminTarget = z.infer<typeof AdminTarget>;

export const AdminAction = z.strictObject({
  id: z.uuid(),
  target_kind: z.enum(ACTION_TARGETS),
  target_id: z.uuid(),
  type: z.enum(ACTION_TYPES),
  ground_kind: z.enum(GROUND_KINDS).nullable(),
  ground_ref: z.string().max(40).nullable(),
  facts: z.string().nullable(),
  automated: z.boolean(),
  until: IsoDateTime.nullable(),
  notice_id: z.uuid().nullable(),
  sor_sent_at: IsoDateTime.nullable(),
  created_at: IsoDateTime,
  actor_handle: Handle.nullable(),
  affected_handle: Handle.nullable(),
});
export type AdminAction = z.infer<typeof AdminAction>;

export const AdminNoticeDetail = AdminNoticeListItem.safeExtend({
  explanation: z.string(),
  notifier_name: z.string().nullable(),
  notifier_email: z.string().nullable(),
  locale: Locale,
  decided_at: IsoDateTime.nullable(),
  target: AdminTarget,
  actions: z.array(AdminAction),
});
export type AdminNoticeDetail = z.infer<typeof AdminNoticeDetail>;

/** What each target kind accepts. */
const TYPES_FOR: Record<string, readonly string[]> = {
  review: ['remove', 'restore'],
  media: ['reject', 'remove'],
  profile: ['restrict', 'restore'],
  user: ['ban', 'unban'],
};

export const ActionRequest = z
  .strictObject({
    target_kind: z.enum(ACTION_TARGETS),
    target_id: z.uuid(),
    type: z.enum(['reject', 'remove', 'restrict', 'restore', 'ban', 'unban']),
    ground_kind: z.enum(GROUND_KINDS).optional(),
    ground_ref: z.string().max(40).optional(),
    facts: reasonText(2000).optional(),
    until: IsoDateTime.optional(),
  })
  .superRefine((a, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (!TYPES_FOR[a.target_kind]?.includes(a.type)) bad('type', 'type does not fit target');
    if ((SOR_TYPES as readonly string[]).includes(a.type)) {
      if (a.ground_kind === undefined) bad('ground_kind', 'required');
      if (a.ground_ref === undefined) bad('ground_ref', 'required');
      else if (a.ground_kind !== undefined && !isGround(a.ground_kind, a.ground_ref)) bad('ground_ref', 'not a ground');
      if (a.facts === undefined) bad('facts', 'required');
    } else {
      for (const f of ['ground_kind', 'ground_ref', 'facts'] as const) if (a[f] !== undefined) bad(f, 'not allowed');
    }
    if (a.until !== undefined && a.type !== 'ban') bad('until', 'only with ban');
  });
export type ActionRequest = z.output<typeof ActionRequest>;

export const ActionResult = z.strictObject({ action: AdminAction, same_file: z.array(z.uuid()) });
export type ActionResult = z.infer<typeof ActionResult>;

/**
 * A notice's decision: no action; an action taken now (`action`); or an action already taken on the same item, say
 * for an earlier notice (`action_id`, P3c review M1). Exactly one of `action` and `action_id`: one strict option,
 * because Zod 4's discriminated union refuses two options with the same `decision`, and a plain union would lose the
 * action's field paths.
 */
export const NoticeDecisionRequest = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('no_action') }),
  z
    .strictObject({
      decision: z.literal('action_taken'),
      action: ActionRequest.optional(),
      action_id: z.uuid().optional(),
    })
    .superRefine((d, ctx) => {
      if ((d.action === undefined) === (d.action_id === undefined))
        ctx.addIssue({ code: 'custom', path: ['action'], message: 'exactly one of action and action_id' });
    }),
]);
export type NoticeDecisionRequest = z.output<typeof NoticeDecisionRequest>;

export const AdminActionsQuery = z.strictObject({
  target: z
    .string()
    .regex(/^(review|media|profile|user):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
});
export const AdminActionList = z.strictObject({ items: z.array(AdminAction) });
export type AdminActionList = z.infer<typeof AdminActionList>;

export const AdminAppealListItem = z.strictObject({
  id: z.uuid(),
  target_kind: z.enum(['moderation_action', 'notice']),
  target_id: z.uuid(),
  explanation: z.string(),
  received_at: IsoDateTime,
  age_s: z.int().min(0),
  decision: z.enum(['appeal_granted', 'appeal_denied']).nullable(),
  decided_at: IsoDateTime.nullable(),
  original: z.union([AdminAction, AdminNoticeListItem]).nullable(),
});
export type AdminAppealListItem = z.infer<typeof AdminAppealListItem>;
export const AdminAppealList = z.strictObject({ items: z.array(AdminAppealListItem), next_cursor: Cursor.nullable() });
export type AdminAppealList = z.infer<typeof AdminAppealList>;

export const AppealDecisionRequest = z.strictObject({ decision: z.enum(['appeal_granted', 'appeal_denied']) });
export type AppealDecisionRequest = z.infer<typeof AppealDecisionRequest>;
