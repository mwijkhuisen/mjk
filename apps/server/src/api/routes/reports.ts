import { ReportAccepted, ReportRequest } from '@mjk/contracts';
import { sql } from 'kysely';
import { spendAltcha } from '../../auth/altcha.ts';
import { BUCKETS, emailKey, enforce, hit, hitIp } from '../../auth/limiter.ts';
import { enqueueMailModeration } from '../../mail/payloads.ts';
import type { ApiApp, ApiDeps } from '../app.ts';
import { readStrict } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { sendJson } from '../respond.ts';

// The public notice form (DSA art. 16, A§13.1, A§14; P3c): POST /reports, for anyone, public host only (the
// `publicOnly` list in app.ts answers 404 on the admin host). The session cookie is never read here, so a signed-in
// member's notice is the same as an anonymous one. Order: the body, ALTCHA (spent once), the 10-a-day limit per IP
// prefix (shared with appeals), then the target, which must be visible now through the public objects only. One
// transaction writes the notice, the receipt job (at most 3 a day per address, P3c security review M1: past them the notice is
// stored and answered the same, with no receipt) and, for `threat` and `csam`, the admins' alert (one per 6 hours,
// site-wide). Nothing here logs: the request log holds no body, address or id.

export function mountReports(v1: ApiApp, deps: ApiDeps): void {
  const { db, keys } = deps;
  if (keys === undefined) throw new Error('reports need keys');

  v1.post('/reports', async (c) => {
    const body = await readStrict(c, ReportRequest);
    if (!(await spendAltcha(db, keys, 'public', body.altcha))) throw new ApiError('bad_request', ['altcha']);
    enforce(deps.logger, BUCKETS.noticePrefixDay, await hitIp(db, BUCKETS.noticePrefixDay, c.var.client));

    // The target, through the public objects only: a removed review, a pending photo and a hidden profile are 404.
    let targetId: string;
    if (body.target_kind === 'review') {
      const r = await sql<{ id: string }>`SELECT id FROM pub_review(${body.target_id}::uuid)`.execute(db);
      if (r.rows[0] === undefined) throw new ApiError('not_found');
      targetId = body.target_id;
    } else if (body.target_kind === 'media') {
      const m = await db.selectFrom('pub_media').select('id').where('id', '=', body.target_id).executeTakeFirst();
      if (m === undefined) throw new ApiError('not_found');
      targetId = body.target_id;
    } else {
      const p = await db
        .selectFrom('pub_profile')
        .select('handle')
        .where('handle', '=', body.target_id)
        .executeTakeFirst();
      const u =
        p === undefined
          ? undefined
          : await db.selectFrom('app_user').select('id').where('handle', '=', p.handle).executeTakeFirst();
      if (u === undefined) throw new ApiError('not_found');
      targetId = u.id;
    }

    const id = await db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('notice')
        .values({
          target_kind: body.target_kind,
          target_id: targetId,
          category: body.category,
          explanation: body.explanation,
          notifier_name: body.name ?? null,
          notifier_email: body.email ?? null,
          good_faith: true,
          locale: body.locale,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (body.email !== undefined && (await hit(trx, BUCKETS.receiptEmailDay, emailKey(keys, body.email))).allowed) {
        await enqueueMailModeration(trx, { mail: 'receipt', id: row.id });
      }
      // One alert per 6 hours is enough: a refused hit queues nothing more.
      if (body.category === 'threat' || body.category === 'csam') {
        if ((await hit(trx, BUCKETS.urgentAlertSite, 'site')).allowed) {
          const admins = await trx
            .selectFrom('app_user')
            .select('id')
            .where('role', '=', 'admin')
            .where('status', '=', 'active')
            .execute();
          for (const a of admins) await enqueueMailModeration(trx, { mail: 'urgent_alert', id: a.id });
        }
      }
      return row.id;
    });
    return sendJson(c, ReportAccepted, { reference: id }, CACHE_PRIVATE, 202);
  });
}
