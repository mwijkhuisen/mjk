import { SOR_TYPES, TERMS_VERSION } from '@mjk/contracts';
import { sql } from 'kysely';
import type { z } from 'zod';
import { open } from '../auth/crypto.ts';
import type { AppKeys } from '../auth/keys.ts';
import { BUCKETS, hit, refund } from '../auth/limiter.ts';
import { settingsOf } from '../auth/me.ts';
import type { Db } from '../db/kysely.ts';
import type { Logger } from '../lib/log.ts';
import { countMailSent, END, mailCap, mailSentThisMonth, nearCap, sendLimit, type Tier } from '../mail/budget.ts';
import { MailError, type Mailer } from '../mail/mailer.ts';
import {
  aad,
  enqueueMailDeletionOwner,
  enqueueMailModeration,
  enqueueMailTermsChanged,
  MAIL_CODE_JOB,
  MAIL_DELETION_OWNER_JOB,
  MAIL_EXPORT_JOB,
  MAIL_INVITE_JOB,
  MAIL_MODERATION_JOB,
  MAIL_NOTICE_JOB,
  MAIL_TERMS_CHANGED_JOB,
  MailCodePayload,
  MailDeletionOwnerPayload,
  MailExportPayload,
  MailInvitePayload,
  MailModerationPayload,
  MailNoticePayload,
  MailTermsChangedPayload,
} from '../mail/payloads.ts';
import { type Locale, type MailKind, render, type TemplateData } from '../mail/templates.ts';
import { appealOpen, appealUntil, signReference } from '../moderation/reference.ts';
import { statementOf } from '../moderation/sor.ts';
import { JobError, type JobHandler } from './types.ts';

// The mail jobs (A§9, A§17.7, ADR-0012). A job opens its sealed values, renders a fixed text, sends it and
// resolves `'consumed'`, so the worker deletes the row: no sealed value outlives the send. A mail that must
// not go out (the drop rules below, and the monthly cap with its reserve for sign-in codes) is consumed too.
// Nothing here logs an address, a code, a subject or a text; logs hold fixed codes, ids and counts.

type Env = Readonly<Record<string, string | undefined>>;
export type MailDeps = { db: Db; keys: AppKeys; mailer: Mailer; logger: Logger; env: Env };

function parse<T extends z.ZodType>(schema: T, payload: unknown): z.infer<T> {
  const r = schema.safeParse(payload);
  if (!r.success) throw new JobError('mail_payload_invalid', { retry: false });
  return r.data;
}

function unseal(key: Buffer, sealed: string | null, aadText: string): string {
  const v = sealed === null ? null : open(key, sealed, aadText);
  if (v === null) throw new JobError('seal_invalid', { retry: false });
  return v;
}

export function mailJobs(deps: MailDeps): Record<string, JobHandler> {
  const { db, keys, mailer, logger, env } = deps;

  const base = (): Pick<TemplateData, 'brand' | 'domain'> => {
    const { MJK_BRAND_NAME: brand, MJK_DOMAIN: domain } = env;
    if (brand === undefined || domain === undefined) throw new JobError('mail_unconfigured', { retry: false });
    return { brand, domain };
  };

  /**
   * The monthly cap (A§17.7): true when this month's count leaves no room for this mail, after one
   * `mail_cap_reached` line with the kind (and the purpose). The `first` tier (a sign-in code, the change notice)
   * may use the whole cap. Without a valid MJK_MAIL_CAP mail is unconfigured.
   */
  async function overCap(tier: Tier, fields: Record<string, string>): Promise<boolean> {
    const cap = mailCap(env);
    if (cap === undefined) throw new JobError('mail_unconfigured', { retry: false });
    if ((await mailSentThisMonth(db)) < sendLimit(cap, tier)) return false;
    logger.warn(fields, 'mail_cap_reached');
    return true;
  }

  /** Render, send, count; a failure is a JobError with a fixed code. Resolves `'consumed'`. */
  async function deliver(to: string, kind: MailKind, locale: Locale, data: Partial<TemplateData>): Promise<'consumed'> {
    let rendered: ReturnType<typeof render>;
    try {
      rendered = render(kind, locale, { ...base(), ...data });
    } catch (err) {
      if (err instanceof JobError) throw err;
      throw new JobError('mail_render_failed', { retry: false });
    }
    try {
      await mailer.send({ to, subject: rendered.subject, text: rendered.text });
    } catch (err) {
      if (err instanceof MailError) throw new JobError(err.code, { retry: err.retry });
      throw new JobError('mail_unavailable', { retry: true });
    }
    // The mail is out: a failure to count it must not fail the job (a retry would send it again).
    try {
      const count = await countMailSent(db);
      const cap = mailCap(env);
      if (cap !== undefined && nearCap(count, cap)) logger.warn({ count, cap }, 'mail_cap_near');
    } catch {
      logger.error({}, 'mail_count_failed');
    }
    return 'consumed';
  }

  const mailCode: JobHandler = async (payload) => {
    const p = parse(MailCodePayload, payload);
    const row = await db
      .selectFrom('email_code')
      .select(['email', 'purpose', sql<boolean>`expires_at <= now()`.as('expired')])
      .where('id', '=', p.email_code_id)
      .executeTakeFirst();
    // Missing or expired: nothing is sent, and the sealed code goes with the job.
    if (row === undefined) return 'consumed';
    const drop = async () => {
      await db.deleteFrom('email_code').where('id', '=', p.email_code_id).execute();
      return 'consumed' as const;
    };
    if (row.expired) return drop();
    const user = await db.selectFrom('app_user').select('status').where('email', '=', row.email).executeTakeFirst();
    // No mail for an address without an active account (sign-in, deletion) or with one already (sign-up, email change).
    const forMember = row.purpose === 'signin' || row.purpose === 'delete';
    if (forMember && user?.status !== 'active') return drop();
    if ((row.purpose === 'signup' || row.purpose === 'email_change') && user !== undefined) return drop();
    const kind: MailKind | undefined =
      row.purpose === 'signin'
        ? 'code_signin'
        : row.purpose === 'signup'
          ? 'code_signup'
          : row.purpose === 'email_change'
            ? 'code_email_change'
            : row.purpose === 'delete'
              ? 'code_delete'
              : undefined;
    if (kind === undefined) throw new JobError('mail_purpose_unsupported', { retry: false });
    // A deletion code is a member's own request from their session (P3d): like a sign-in code it may use the reserve.
    const tier = forMember ? 'first' : 'standard';
    if (await overCap(tier, { kind: MAIL_CODE_JOB, purpose: row.purpose })) return drop();
    const code = unseal(keys.code_seal, p.sealed, aad.code(p.email_code_id));
    return deliver(row.email, kind, p.locale, { code });
  };

  const mailInvite: JobHandler = async (payload) => {
    const p = parse(MailInvitePayload, payload);
    const invite = await db
      .selectFrom('invite')
      .select([
        sql<boolean>`expires_at <= now()`.as('expired'),
        sql<string>`(expires_at AT TIME ZONE 'Europe/Amsterdam')::date::text`.as('until'),
      ])
      .where('id', '=', p.invite_id)
      .executeTakeFirst();
    if (invite === undefined || invite.expired) return 'consumed';
    if (await overCap('standard', { kind: MAIL_INVITE_JOB })) return 'consumed';
    const code = unseal(keys.code_seal, p.sealed_code, aad.inviteCode(p.invite_id));
    const to = unseal(keys.code_seal, p.sealed_to, aad.inviteTo(p.invite_id));
    return deliver(to, 'invite', p.locale, { code, validUntil: invite.until });
  };

  const mailNotice: JobHandler = async (payload) => {
    const p = parse(MailNoticePayload, payload);
    const contact = env.MJK_CONTACT_EMAIL;
    if (contact === undefined) throw new JobError('mail_unconfigured', { retry: false });
    const notice = p.notice ?? 'email_changed';
    // The account notices (the old address's email-change notice, an added passkey) are the member's alarm for a
    // taken-over account (A§16.2): they go first, like a code.
    if (await overCap('first', { kind: MAIL_NOTICE_JOB, notice })) return 'consumed';
    const to = unseal(keys.code_seal, p.sealed_to, aad.noticeTo(p.user_id, notice));
    return deliver(to, notice, p.locale, { contact });
  };

  // The export is ready (P2c): the address is read from `app_user` now, so a changed address gets it and nothing
  // is sealed. An export that expired, failed or went with its account, or a member no longer active, gets none.
  const mailExport: JobHandler = async (payload) => {
    const p = parse(MailExportPayload, payload);
    const row = await db
      .selectFrom('data_export as e')
      .innerJoin('app_user as u', 'u.id', 'e.user_id')
      .select(['u.email', 'u.status'])
      .where('e.id', '=', p.export_id)
      .where('e.user_id', '=', p.user_id)
      .where('e.state', '=', 'ready')
      .where('e.expires_at', '>', sql<Date>`now()`)
      .executeTakeFirst();
    if (row === undefined || row.status !== 'active') return 'consumed';
    if (await overCap('standard', { kind: MAIL_EXPORT_JOB })) return 'consumed';
    return deliver(row.email, 'export_ready', p.locale, {});
  };

  // P3d (owner Q8): the terms changed. The address is read now; only an active member who has still not accepted
  // the current version gets it. Over the cap it waits for the month's end (the same job again), never dropped.
  const mailTermsChanged: JobHandler = async (payload) => {
    const p = parse(MailTermsChangedPayload, payload);
    const u = await db
      .selectFrom('app_user')
      .select(['email', 'status', 'terms_version'])
      .where('id', '=', p.user_id)
      .executeTakeFirst();
    if (u === undefined || u.status !== 'active' || u.terms_version === TERMS_VERSION) return 'consumed';
    if (await overCap('standard', { kind: MAIL_TERMS_CHANGED_JOB })) {
      const { rows } = await sql<{ at: Date }>`SELECT ${END} AS at`.execute(db);
      await enqueueMailTermsChanged(db, { userId: p.user_id, locale: p.locale, runAt: rows[0]?.at as Date });
      return 'consumed';
    }
    return deliver(u.email, 'terms_changed', p.locale, {});
  };

  // P3d (A§13.5, owner Q4): the owner's line "<id> deleted <time> (<choice>)" to MJK_CONTACT_EMAIL, the fallback
  // list of a restore's replay when production's audit_log is lost too. Over the cap it waits for the month's end
  // (the same job again) instead of being dropped.
  const mailDeletionOwner: JobHandler = async (payload) => {
    const p = parse(MailDeletionOwnerPayload, payload);
    const to = env.MJK_CONTACT_EMAIL;
    if (to === undefined) throw new JobError('mail_unconfigured', { retry: false });
    if (await overCap('standard', { kind: MAIL_DELETION_OWNER_JOB })) {
      const { rows } = await sql<{ at: Date }>`SELECT ${END} AS at`.execute(db);
      await enqueueMailDeletionOwner(db, {
        userId: p.user_id,
        choice: p.choice,
        at: new Date(p.at),
        runAt: rows[0]?.at as Date,
      });
      return 'consumed';
    }
    return deliver(to, 'deletion_owner', 'nl', { deletion: { accountId: p.user_id, at: p.at, choice: p.choice } });
  };

  // P3c's moderation mails (A§13.1, A§17.7). Ids only: the address and the locale are read when the mail goes, and
  // each mail's `*_sent_at` is set after the send, so a retry or a second job never sends it twice. The receipt uses
  // the 50 % tier, the other four the 70 % one, none the reserve. A mail that cannot go yet waits (P3c D6): the same
  // job again, never a drop; only the admins' urgent alert is dropped over its tier (P3c review M3).
  type Moderation = z.infer<typeof MailModerationPayload>;
  const NOTICE_MAX_AGE = 7 * 86_400_000;

  const waitUntil = async (p: Moderation, runAt: Date): Promise<'consumed'> => {
    await enqueueMailModeration(db, { ...p, runAt });
    return 'consumed';
  };

  /** A slot of an anonymous bucket that a receipt spent. */
  type Slot = { bucket: (typeof BUCKETS)[keyof typeof BUCKETS]; windowStart: Date };

  /**
   * The slots the mail spent when it may go now (none but a receipt's); else the job that waits for the cap month's
   * end or the bucket's next window. A receipt counts in its own share first (`receipt_site_day`), then in the
   * shared anonymous bucket, so receipts never take more than 10 of the day's 20 (P3c security review M1).
   */
  async function gate(p: Moderation, tier: Tier): Promise<'consumed' | Slot[]> {
    // The cap first, so a mail that waits for it spends no slot of the day's buckets.
    if (await overCap(tier, { kind: MAIL_MODERATION_JOB, mail: p.mail })) {
      const { rows } = await sql<{ at: Date }>`SELECT ${END} AS at`.execute(db);
      return waitUntil(p, rows[0]?.at as Date);
    }
    if (tier !== 'receipt') return [];
    const slots: Slot[] = [];
    for (const bucket of [BUCKETS.receiptSiteDay, BUCKETS.anonMailSiteDay]) {
      const h = await hit(db, bucket, 'site');
      if (!h.allowed) {
        // The share's slot goes back: the receipt was not sent.
        for (const s of slots) await refund(db, s.bucket, 'site', s.windowStart);
        return waitUntil(p, new Date(h.windowStart.getTime() + bucket.windowS * 1000));
      }
      slots.push({ bucket, windowStart: h.windowStart });
    }
    return slots;
  }

  /** The mail is out: a failure to mark it must not fail the job (a retry would send it again). */
  async function marked(update: () => Promise<unknown>): Promise<'consumed'> {
    try {
      await update();
    } catch {
      logger.error({}, 'mail_mark_failed');
    }
    return 'consumed';
  }

  /** The reported page's path (no language prefix), or undefined when it is gone. */
  async function pathOf(kind: string, id: string): Promise<string | undefined> {
    if (kind === 'review') return `/reviews/${id}`;
    if (kind === 'media') {
      const row = await db
        .selectFrom('media as m')
        .innerJoin('review as r', 'r.id', 'm.review_id')
        .select('r.id')
        .where('m.id', '=', id)
        .executeTakeFirst();
      return row === undefined ? undefined : `/reviews/${row.id}`;
    }
    if (kind === 'profile') {
      const row = await db
        .selectFrom('app_user')
        .select('handle')
        .where('id', '=', id)
        .where('status', '<>', 'deleted')
        .executeTakeFirst();
      return row === undefined ? undefined : `/u/${row.handle}`;
    }
    return undefined;
  }

  const noticeOf = (id: string) =>
    db
      .selectFrom('notice')
      .select([
        'id',
        'category',
        'target_kind',
        'target_id',
        'notifier_email',
        'locale',
        'decision',
        'decided_at',
        'ack_sent_at',
        'decision_sent_at',
        sql<boolean>`received_at < now() - make_interval(secs => ${NOTICE_MAX_AGE / 1000})`.as('stale'),
      ])
      .where('id', '=', id)
      .executeTakeFirst();

  const appealExists = async (kind: 'notice' | 'moderation_action', id: string): Promise<boolean> =>
    (await db
      .selectFrom('notice')
      .select('id')
      .where('category', '=', 'appeal')
      .where('target_kind', '=', kind)
      .where('target_id', '=', id)
      .executeTakeFirst()) !== undefined;

  /** A member's address and locale, or undefined for an account that is gone (a banned member still gets mail). */
  async function memberOf(id: string | null, only?: 'active') {
    if (id === null) return undefined;
    const u = await db
      .selectFrom('app_user')
      .select(['email', 'status', 'settings'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (u === undefined || u.status === 'deleted' || (only !== undefined && u.status !== only)) return undefined;
    return { email: u.email, locale: settingsOf(u.settings).locale };
  }

  const mailModeration: JobHandler = async (payload) => {
    const p = parse(MailModerationPayload, payload);
    const now = new Date();

    if (p.mail === 'receipt') {
      const n = await noticeOf(p.id);
      if (n === undefined || n.ack_sent_at !== null || n.category === 'appeal' || n.notifier_email === null) {
        return 'consumed';
      }
      // A flood cannot build an endless backlog: a receipt that waited a week is not worth sending.
      if (n.stale) {
        logger.info({ mail: 'receipt' }, 'mail_receipt_expired');
        return 'consumed';
      }
      const held = await gate(p, 'receipt');
      if (held === 'consumed') return held;
      try {
        const path = await pathOf(n.target_kind, n.target_id);
        await deliver(n.notifier_email, 'notice_receipt', n.locale as Locale, {
          reference: n.id,
          ...(path === undefined ? {} : { path }),
        });
      } catch (err) {
        // Not sent: the day's anonymous slots go back, so an outage never uses them up (P3c review L1).
        for (const s of held) await refund(db, s.bucket, 'site', s.windowStart);
        throw err;
      }
      return marked(() => db.updateTable('notice').set({ ack_sent_at: sql`now()` }).where('id', '=', p.id).execute());
    }

    if (p.mail === 'decision') {
      const n = await noticeOf(p.id);
      if (
        n === undefined ||
        n.decision_sent_at !== null ||
        n.decision === null ||
        n.decided_at === null ||
        n.category === 'appeal' ||
        n.notifier_email === null
      ) {
        return 'consumed';
      }
      if ((await gate(p, 'standard')) === 'consumed') return 'consumed';
      const open = appealOpen(n.decided_at, now) && !(await appealExists('notice', n.id));
      await deliver(n.notifier_email, 'notice_decision', n.locale as Locale, {
        reference: n.id,
        outcome: n.decision,
        appeal: open
          ? { reference: signReference(keys, 'notice', n.id), until: appealUntil(n.decided_at).toISOString() }
          : null,
      });
      return marked(() =>
        db.updateTable('notice').set({ decision_sent_at: sql`now()` }).where('id', '=', p.id).execute(),
      );
    }

    if (p.mail === 'sor') {
      const a = await db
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
          'affected_user_id',
          'sor_sent_at',
        ])
        .where('id', '=', p.id)
        .executeTakeFirst();
      // An action without a statement (approve, unban, restore) has nothing to send.
      if (a === undefined || a.sor_sent_at !== null || !(SOR_TYPES as readonly string[]).includes(a.type)) {
        return 'consumed';
      }
      const member = await memberOf(a.affected_user_id);
      if (member === undefined) return 'consumed';
      if ((await gate(p, 'standard')) === 'consumed') return 'consumed';
      let statement: ReturnType<typeof statementOf>;
      try {
        statement = statementOf(a, keys, now, await appealExists('moderation_action', a.id));
      } catch {
        // A row the contract refuses (no ground, say): a retry reads the same row.
        throw new JobError('statement_invalid', { retry: false });
      }
      await deliver(member.email, 'statement_of_reasons', member.locale, { statement });
      return marked(() =>
        db.updateTable('moderation_action').set({ sor_sent_at: sql`now()` }).where('id', '=', p.id).execute(),
      );
    }

    if (p.mail === 'appeal_decision') {
      const n = await noticeOf(p.id);
      if (n === undefined || n.category !== 'appeal' || n.decision === null || n.decision_sent_at !== null) {
        return 'consumed';
      }
      let to: string | null | undefined;
      if (n.target_kind === 'moderation_action') {
        const a = await db
          .selectFrom('moderation_action')
          .select('affected_user_id')
          .where('id', '=', n.target_id)
          .executeTakeFirst();
        to = (await memberOf(a?.affected_user_id ?? null))?.email;
      } else if (n.target_kind === 'notice') {
        to = (await noticeOf(n.target_id))?.notifier_email;
      }
      if (to === undefined || to === null) return 'consumed';
      if ((await gate(p, 'standard')) === 'consumed') return 'consumed';
      await deliver(to, 'appeal_decision', n.locale as Locale, { reference: n.id, outcome: n.decision });
      return marked(() =>
        db.updateTable('notice').set({ decision_sent_at: sql`now()` }).where('id', '=', p.id).execute(),
      );
    }

    // urgent_alert: the admin's id was chosen by the api; the mail holds no notice content at all.
    const admin = await memberOf(p.id, 'active');
    if (admin === undefined) return 'consumed';
    // A late alert is worthless (P3c review M3): over its tier it is consumed unsent, never kept for next month.
    if (await overCap('standard', { kind: MAIL_MODERATION_JOB, mail: p.mail })) {
      logger.warn({ mail: 'urgent_alert' }, 'mail_alert_dropped');
      return 'consumed';
    }
    return deliver(admin.email, 'urgent_alert', admin.locale, {});
  };

  return {
    [MAIL_CODE_JOB]: mailCode,
    [MAIL_INVITE_JOB]: mailInvite,
    [MAIL_NOTICE_JOB]: mailNotice,
    [MAIL_EXPORT_JOB]: mailExport,
    [MAIL_MODERATION_JOB]: mailModeration,
    [MAIL_DELETION_OWNER_JOB]: mailDeletionOwner,
    [MAIL_TERMS_CHANGED_JOB]: mailTermsChanged,
  };
}
