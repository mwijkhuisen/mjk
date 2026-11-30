import { AdminPhotoQueue, AdminPhotoQueueQuery, AdminQueueSummary } from '@mjk/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { type AdminMount, requireStaff } from '../admin.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { ApiError } from '../errors.ts';
import { parseQuery } from '../query.ts';
import { sendJson } from '../respond.ts';

// The moderation queue (P3c PR 2; A§13.1 "the admin queue shows each notice's age", A§14): GET /api/admin/queue,
// the counts and the oldest ages for the dashboard, and GET /api/admin/queue/photos, the photos that wait for a
// moderator, oldest first. A photo waits when it is `pending_review`, on a review (an unattached one is still the
// author's draft) and its author is active (a banned member's photo is never published). Photo ids are uuidv7, so
// the id is both the order and the cursor. Ages are whole seconds on the database's clock.

const AGE = (column: ReturnType<typeof sql>) =>
  sql<number | null>`floor(extract(epoch FROM now() - min(${column})))::int`;

export const mountQueue: AdminMount = (admin, { db }) => {
  admin.get('/queue', async (c) => {
    const staff = requireStaff(c);
    const photos = await db
      .selectFrom('media as md')
      .innerJoin('app_user as u', 'u.id', 'md.user_id')
      .select([sql<number>`count(*)::int`.as('count'), AGE(sql`md.created_at`).as('oldest')])
      .where('md.state', '=', 'pending_review')
      .where('md.review_id', 'is not', null)
      .where('u.status', '=', 'active')
      .executeTakeFirstOrThrow();
    const notices = await db
      .selectFrom('notice')
      .select([
        sql<number>`count(*)::int`.as('count'),
        sql<number>`count(*) FILTER (WHERE category IN ('threat', 'csam'))::int`.as('urgent'),
        AGE(sql`received_at`).as('oldest'),
      ])
      .where('decision', 'is', null)
      .where('category', '<>', 'appeal')
      .executeTakeFirstOrThrow();
    const appeals =
      staff.user.role === 'admin'
        ? await db
            .selectFrom('notice')
            .select(sql<number>`count(*)::int`.as('count'))
            .where('decision', 'is', null)
            .where('category', '=', 'appeal')
            .executeTakeFirstOrThrow()
        : null;
    // P3c PR 3: the museum changes that wait (the sync's diffs and members' reports), and the source rows no rule
    // matched (match resolution is an admin's).
    const changes = await db
      .selectFrom('museum_change')
      .select([
        sql<number>`count(*)::int`.as('count'),
        sql<number>`count(*) FILTER (WHERE origin = 'report')::int`.as('reports'),
        AGE(sql`created_at`).as('oldest'),
      ])
      .where('state', '=', 'pending')
      .executeTakeFirstOrThrow();
    const matches =
      staff.user.role === 'admin'
        ? await db
            .selectFrom('museum_source_row')
            .select(sql<number>`count(*)::int`.as('count'))
            .where('match_state', 'in', ['new', 'ambiguous'])
            .where('gone_since_run_id', 'is', null)
            .executeTakeFirstOrThrow()
        : null;
    return sendJson(
      c,
      AdminQueueSummary,
      {
        photos: { count: photos.count, oldest_age_s: photos.oldest === null ? null : Math.max(0, photos.oldest) },
        notices: {
          count: notices.count,
          urgent: notices.urgent,
          oldest_age_s: notices.oldest === null ? null : Math.max(0, notices.oldest),
        },
        appeals: appeals === null ? null : { count: appeals.count },
        changes: {
          count: changes.count,
          reports: changes.reports,
          oldest_age_s: changes.oldest === null ? null : Math.max(0, changes.oldest),
        },
        matches: matches === null ? null : { count: matches.count },
      },
      CACHE_PRIVATE,
    );
  });

  admin.get('/queue/photos', async (c) => {
    requireStaff(c);
    const q = parseQuery(c, AdminPhotoQueueQuery);
    const after = q.cursor === undefined ? undefined : z.uuid().safeParse(q.cursor);
    if (after !== undefined && !after.success) throw new ApiError('bad_request', ['cursor']);
    const limit = q.limit;
    let query = db
      .selectFrom('media as md')
      .innerJoin('app_user as u', 'u.id', 'md.user_id')
      .innerJoin('museum as m', 'm.id', 'md.museum_id')
      .select([
        'md.id',
        'md.review_id',
        'm.name as museum_name',
        'u.handle as author_handle',
        'md.alt_text',
        'md.width',
        'md.height',
        sql<number>`GREATEST(0, floor(extract(epoch FROM now() - md.created_at)))::int`.as('age_s'),
        sql<number>`(SELECT count(*)::int FROM media a WHERE a.user_id = md.user_id AND a.state = 'approved')`.as(
          'author_approved',
        ),
      ])
      .where('md.state', '=', 'pending_review')
      .where('md.review_id', 'is not', null)
      .where('u.status', '=', 'active')
      .orderBy('md.id')
      .limit(limit + 1);
    if (after?.success) query = query.where('md.id', '>', after.data);
    const rows = await query.execute();
    const page = rows.slice(0, limit);
    const items = page.map((r) => ({
      id: r.id,
      review_id: r.review_id as string,
      museum_name: r.museum_name,
      author_handle: r.author_handle,
      alt_text: r.alt_text,
      width: r.width as number,
      height: r.height as number,
      age_s: r.age_s,
      author_approved: r.author_approved,
    }));
    const last = page.at(-1);
    return sendJson(
      c,
      AdminPhotoQueue,
      { items, next_cursor: rows.length > limit && last !== undefined ? last.id : null },
      CACHE_PRIVATE,
    );
  });
};
