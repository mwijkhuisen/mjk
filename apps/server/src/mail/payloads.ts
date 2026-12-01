import { z } from 'zod';
import { seal } from '../auth/crypto.ts';
import type { AppKeys } from '../auth/keys.ts';
import type { Db } from '../db/kysely.ts';
import { enqueueIn } from '../worker/queue.ts';
import type { Locale } from './templates.ts';

// The mail jobs' payloads (A§8, A§9): ids plus the one exception to "ids only", values sealed with
// AES-256-GCM under `code_seal`, with the kind and the row's id (the email_code, invite or user) in the
// associated data, so a sealed value cannot be moved to another row or kind (the job's id is not known
// before the insert). The helpers enqueue inside the caller's transaction, so the row they belong to
// and the job commit together. The worker deletes the job on success, so a sealed value never outlives it.

export const MAIL_CODE_JOB = 'mail_code';
export const MAIL_INVITE_JOB = 'mail_invite';
export const MAIL_NOTICE_JOB = 'mail_notice';
/** Ids and the locale only: the worker reads the address from `app_user` when it sends (P2c owner decision). */
export const MAIL_EXPORT_JOB = 'mail_export';

const LocaleSchema = z.enum(['nl', 'en']);
const Id = z.uuid();
const Sealed = z.string().max(1024).nullable();

export const MailCodePayload = z.strictObject({ email_code_id: Id, locale: LocaleSchema, sealed: Sealed });
export const MailInvitePayload = z.strictObject({
  invite_id: Id,
  locale: LocaleSchema,
  sealed_code: Sealed,
  sealed_to: Sealed,
});
/**
 * The account notices of `mail_notice`: P2a's email change (to the old address), P2b's added passkey and P3d's
 * deletion confirmation (A§13.5: sent once the account row is gone, so its address can only be the sealed one).
 */
export const MAIL_NOTICES = ['email_changed', 'passkey_added', 'account_deleted'] as const;
export type MailNotice = (typeof MAIL_NOTICES)[number];
/** `notice` is absent in the jobs P2a enqueued, which are email-change notices. */
export const MailNoticePayload = z.strictObject({
  user_id: Id,
  locale: LocaleSchema,
  sealed_to: Sealed,
  notice: z.enum(MAIL_NOTICES).optional(),
});
export const MailExportPayload = z.strictObject({ user_id: Id, export_id: Id, locale: LocaleSchema });

/**
 * P3c's moderation mails (A§13.1): a notice's receipt and decision, a statement of reasons, an appeal's decision,
 * and the admins' alert on an urgent notice. Ids only, nothing sealed: the worker reads the address and the locale
 * from the row when it sends (the notice, the action's member, or the admin for `urgent_alert`).
 */
export const MAIL_MODERATION_JOB = 'mail_moderation';
export const MODERATION_MAILS = ['receipt', 'decision', 'sor', 'appeal_decision', 'urgent_alert'] as const;
export type ModerationMail = (typeof MODERATION_MAILS)[number];
/** `id` is the notice's (receipt, decision, appeal_decision), the action's (sor) or the admin's user id (urgent_alert). */
export const MailModerationPayload = z.strictObject({ mail: z.enum(MODERATION_MAILS), id: Id });

export function enqueueMailModeration(trx: Db, a: { mail: ModerationMail; id: string; runAt?: Date }): Promise<string> {
  return enqueueIn(
    trx,
    MAIL_MODERATION_JOB,
    { mail: a.mail, id: a.id },
    a.runAt === undefined ? {} : { runAt: a.runAt },
  );
}

/**
 * P3d (A§13.5, owner Q4): the owner's line for a restore's replay, "<account id> deleted <time> (<choice>)", to
 * MJK_CONTACT_EMAIL. Ids and codes only, nothing sealed: the account is gone when it is sent.
 */
export const MAIL_DELETION_OWNER_JOB = 'mail_deletion_owner';
export const MailDeletionOwnerPayload = z.strictObject({
  user_id: Id,
  choice: z.enum(['all', 'keep']),
  at: z.iso.datetime(),
});

export function enqueueMailDeletionOwner(
  trx: Db,
  a: { userId: string; choice: 'all' | 'keep'; at: Date; runAt?: Date },
): Promise<string> {
  return enqueueIn(
    trx,
    MAIL_DELETION_OWNER_JOB,
    { user_id: a.userId, choice: a.choice, at: a.at.toISOString() },
    a.runAt === undefined ? {} : { runAt: a.runAt },
  );
}

/**
 * P3d (owner Q8): "the terms changed", one per member who has not accepted the current version. The id and locale
 * only: the address is read when it is sent, and a member who accepted or left in the meantime gets none.
 */
export const MAIL_TERMS_CHANGED_JOB = 'mail_terms_changed';
export const MailTermsChangedPayload = z.strictObject({ user_id: Id, locale: LocaleSchema });

export function enqueueMailTermsChanged(trx: Db, a: { userId: string; locale: Locale; runAt?: Date }): Promise<string> {
  return enqueueIn(
    trx,
    MAIL_TERMS_CHANGED_JOB,
    { user_id: a.userId, locale: a.locale },
    a.runAt === undefined ? {} : { runAt: a.runAt },
  );
}

export const aad = {
  code: (emailCodeId: string) => `mail_code:${emailCodeId}`,
  inviteCode: (inviteId: string) => `mail_invite:code:${inviteId}`,
  inviteTo: (inviteId: string) => `mail_invite:to:${inviteId}`,
  /** P2a's string for the email change; each other notice binds its own name, so a sealed address cannot move between them. */
  noticeTo: (userId: string, notice: MailNotice = 'email_changed') =>
    notice === 'email_changed' ? `mail_notice:to:${userId}` : `mail_notice:${notice}:to:${userId}`,
};

/** A code lives 10 minutes and the backoff starts at 15: a retry is useless, the member asks again. */
export function enqueueMailCode(
  trx: Db,
  keys: AppKeys,
  a: { emailCodeId: string; code: string; locale: Locale },
): Promise<string> {
  return enqueueIn(
    trx,
    MAIL_CODE_JOB,
    {
      email_code_id: a.emailCodeId,
      locale: a.locale,
      sealed: seal(keys.code_seal, a.code, aad.code(a.emailCodeId)),
    },
    { maxAttempts: 1 },
  );
}

export function enqueueMailInvite(
  trx: Db,
  keys: AppKeys,
  a: { inviteId: string; code: string; to: string; locale: Locale },
): Promise<string> {
  return enqueueIn(
    trx,
    MAIL_INVITE_JOB,
    {
      invite_id: a.inviteId,
      locale: a.locale,
      sealed_code: seal(keys.code_seal, a.code, aad.inviteCode(a.inviteId)),
      sealed_to: seal(keys.code_seal, a.to, aad.inviteTo(a.inviteId)),
    },
    {},
  );
}

/** An account notice (`notice` defaults to the email change's), sealed to its recipient. */
export function enqueueMailNotice(
  trx: Db,
  keys: AppKeys,
  a: { userId: string; to: string; locale: Locale; notice?: MailNotice },
): Promise<string> {
  const notice = a.notice ?? 'email_changed';
  return enqueueIn(
    trx,
    MAIL_NOTICE_JOB,
    {
      user_id: a.userId,
      locale: a.locale,
      sealed_to: seal(keys.code_seal, a.to, aad.noticeTo(a.userId, notice)),
      notice,
    },
    {},
  );
}
