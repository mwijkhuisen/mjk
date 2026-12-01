import { AdminInviteCreate, AdminInviteCreated, AdminInviteList, AdminInviteQuery } from '@mjk/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { writeAudit } from '../../audit.ts';
import { createInvite } from '../../auth/invite.ts';
import { enqueueMailInvite } from '../../mail/payloads.ts';
import { type AdminMount, requireAdmin } from '../admin.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { parseParam, parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';

// Invites for admins (P3c; A§9, A§14): GET, POST and DELETE /api/admin/invites. The code is in the 201 answer once;
// the table keeps only its HMAC and the list never has either (the contract has no field for them). It is never
// logged and never in an audit row, which holds `max_uses`, `days` and whether a mail went out. The address of a
// mailed invite goes only into its sealed `mail_invite` job, in the same transaction. Revoking an open invite sets
// its `expires_at` to now: nothing is deleted.

const TS_FORMAT = `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`;

/** A page position: the invite's creation time at microsecond precision, and its id. */
const PageCursor = z.strictObject({
  t: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/)
    .refine((t) => {
      // A real instant (PostgreSQL logs the value of a failed ::timestamptz cast), and no year 0.
      if (t.startsWith('0000')) return false;
      const d = new Date(`${t.slice(0, 23)}Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString() === `${t.slice(0, 23)}Z`;
    }),
  i: z.uuid(),
});

function decodeCursor(text: string): z.infer<typeof PageCursor> {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
  } catch {
    throw new ApiError('bad_request', ['cursor']);
  }
  const parsed = PageCursor.safeParse(value);
  if (!parsed.success) throw new ApiError('bad_request', ['cursor']);
  return parsed.data;
}

type InviteRow = {
  id: string;
  note: string | null;
  max_uses: number;
  uses: number;
  expires_at: Date;
  created_at: Date;
  created_key: string;
  created_by_handle: string | null;
  state: 'open' | 'used' | 'expired';
};

export const mountInvites: AdminMount = (admin, { db, keys }) => {
  admin.get('/invites', async (c) => {
    requireAdmin(c);
    const q = parseQuery(c, AdminInviteQuery);
    const at = q.cursor === undefined ? undefined : decodeCursor(q.cursor);
    const rows = (
      await sql<InviteRow>`
        SELECT i.id, i.note, i.max_uses, i.uses, i.expires_at, i.created_at,
               to_char(i.created_at AT TIME ZONE 'UTC', ${TS_FORMAT}::text) AS created_key,
               u.handle::text AS created_by_handle,
               CASE WHEN i.uses >= i.max_uses THEN 'used'
                    WHEN i.expires_at <= now() THEN 'expired'
                    ELSE 'open' END AS state
          FROM invite i LEFT JOIN app_user u ON u.id = i.created_by
         WHERE ${at === undefined ? sql`TRUE` : sql`(i.created_at, i.id) < (${at.t}::timestamptz, ${at.i}::uuid)`}
         ORDER BY i.created_at DESC, i.id DESC
         LIMIT ${q.limit + 1}`.execute(db)
    ).rows;
    const last = rows[q.limit - 1];
    const next =
      rows.length > q.limit && last !== undefined
        ? Buffer.from(JSON.stringify({ t: last.created_key, i: last.id }), 'utf8').toString('base64url')
        : null;
    const items = rows.slice(0, q.limit).map((r) => ({
      id: r.id,
      note: r.note,
      max_uses: r.max_uses,
      uses: r.uses,
      expires_at: r.expires_at.toISOString(),
      created_at: r.created_at.toISOString(),
      created_by_handle: r.created_by_handle,
      state: r.state,
    }));
    return sendJson(c, AdminInviteList, { items, next_cursor: next }, CACHE_PRIVATE);
  });

  admin.post('/invites', async (c) => {
    const staff = requireAdmin(c);
    const body = await readJson(c, AdminInviteCreate);
    if (keys === undefined) throw new Error('invites_need_keys');
    const made = await db.transaction().execute(async (trx) => {
      const inv = await createInvite(trx, keys, {
        maxUses: body.uses,
        days: body.days,
        note: body.note ?? null,
        createdBy: staff.user.id,
      });
      if (body.email !== undefined) {
        await enqueueMailInvite(trx, keys, { inviteId: inv.id, code: inv.code, to: body.email, locale: body.locale });
      }
      await writeAudit(trx, {
        actorId: staff.user.id,
        actorKind: staff.user.role,
        action: 'invite.create',
        targetKind: 'invite',
        targetId: inv.id,
        detail: { max_uses: body.uses, days: body.days, mailed: body.email !== undefined },
      });
      return inv;
    });
    return sendJson(
      c,
      AdminInviteCreated,
      { id: made.id, code: made.code, expires_at: made.expiresAt.toISOString(), max_uses: body.uses },
      CACHE_PRIVATE,
      201,
    );
  });

  admin.delete('/invites/:id', async (c) => {
    const staff = requireAdmin(c);
    const id = parseParam('id', c.req.param('id'), z.uuid());
    await db.transaction().execute(async (trx) => {
      const done = await trx
        .updateTable('invite')
        .set({ expires_at: sql<Date>`now()` })
        .where('id', '=', id)
        .whereRef('uses', '<', 'max_uses')
        .where('expires_at', '>', sql<Date>`now()`)
        .returning('id')
        .executeTakeFirst();
      if (done === undefined) {
        // Used up or already expired is a 409; no such invite is a 404.
        const known = await trx.selectFrom('invite').select('id').where('id', '=', id).executeTakeFirst();
        throw new ApiError(known === undefined ? 'not_found' : 'conflict');
      }
      await writeAudit(trx, {
        actorId: staff.user.id,
        actorKind: staff.user.role,
        action: 'invite.revoke',
        targetKind: 'invite',
        targetId: id,
      });
    });
    c.header('Cache-Control', CACHE_PRIVATE);
    return c.body(null, 204);
  });
};
