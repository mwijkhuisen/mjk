import { ActionResult, MediaIdParam, PreviewQuery } from '@mjk/contracts';
import { writeAudit } from '../../audit.ts';
import { QUARANTINE_DIR } from '../../media/limits.ts';
import { readPreview } from '../../media/preview.ts';
import { type AdminMount, requireStaff } from '../admin.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';
import { takeActionOrThrow } from './actions.ts';

// A moderator's view of a photo that waits, and its approval (P3c PR 2; A§12, A§14). The preview is the author's
// preview for staff: the same variant from quarantine and the same headers as GET /api/v1/uploads/:id/preview
// (Caddy keeps its sandbox CSP on the admin host), for any photo in `pending_review` and a 404 for everything
// else. The approval goes through takeAction (a moderator's own photo is refused, the owner must be active),
// with one audit row; rejecting stays POST /api/admin/actions with type `reject` and its statement of reasons.

const mediaId = (raw: string | undefined): string => {
  const parsed = MediaIdParam.safeParse(raw);
  if (!parsed.success) throw new ApiError('not_found');
  return parsed.data;
};

export const mountMedia: AdminMount = (admin, deps) => {
  const { db } = deps;
  const root = deps.quarantineDir ?? QUARANTINE_DIR;

  admin.get('/media/:id/preview', async (c) => {
    requireStaff(c);
    const id = mediaId(c.req.param('id'));
    const q = parseQuery(c, PreviewQuery);
    const photo = await db
      .selectFrom('media')
      .select(['id', 'width', 'height', 'state'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (photo === undefined || photo.state !== 'pending_review') throw new ApiError('not_found');
    const bytes = await readPreview(root, photo, Number(q.w));
    if (bytes === undefined) throw new ApiError('not_found');
    return c.body(new Uint8Array(bytes), 200, {
      'Content-Type': 'image/webp',
      'Cache-Control': CACHE_PRIVATE,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
  });

  admin.post('/media/:id/approve', async (c) => {
    const staff = requireStaff(c);
    const id = mediaId(c.req.param('id'));
    const actor = { id: staff.user.id, role: staff.user.role };
    const { result } = await db.transaction().execute(async (trx) => {
      const done = await takeActionOrThrow(trx, actor, { target_kind: 'media', target_id: id, type: 'approve' });
      await writeAudit(trx, {
        actorId: actor.id,
        actorKind: actor.role,
        action: 'moderation.approve',
        targetKind: 'media',
        targetId: id,
        detail: { action_id: done.actionId },
      });
      return done;
    });
    return sendJson(c, ActionResult, result, CACHE_PRIVATE, 201);
  });
};
