import { AdminListVersion, AdminListVersionCreate, AdminListVersions } from '@mjk/contracts';
import { sql } from 'kysely';
import type { Db } from '../../db/kysely.ts';
import { publishList } from '../../museums/curation.ts';
import { type AdminMount, requireAdmin } from '../admin.ts';
import { readJson } from '../body.ts';
import { CACHE_PRIVATE } from '../cache.ts';
import { sendJson } from '../respond.ts';
import { actorOf, inTx } from './museums.ts';

// The frozen Museumkaart lists (P3c PR 3; A§7.5, A§14): GET /api/admin/list-versions, newest first (the first is the
// current list and its N, the count of its members), and POST /api/admin/list-versions, which calls the CLI's
// `publishList` (the participating, visible museums copied into a new version; no future date, only a newer one; one
// `list.publish` audit row). A version is never removed.

async function versions(db: Db, publishedOn?: string): Promise<AdminListVersion[]> {
  let q = db
    .selectFrom('mk_list_version as v')
    .leftJoin('app_user as u', 'u.id', 'v.published_by')
    .select([
      'v.id',
      'v.published_on',
      sql<number>`(SELECT count(*)::int FROM mk_list_member m WHERE m.list_version_id = v.id)`.as('n'),
      sql<string | null>`u.handle::text`.as('published_by'),
    ])
    .orderBy('v.published_on', 'desc')
    .limit(50);
  if (publishedOn !== undefined) q = q.where('v.published_on', '=', publishedOn);
  return q.execute();
}

export const mountListVersions: AdminMount = (admin, { db }) => {
  admin.get('/list-versions', async (c) => {
    requireAdmin(c);
    return sendJson(c, AdminListVersions, { items: await versions(db) }, CACHE_PRIVATE);
  });

  admin.post('/list-versions', async (c) => {
    const staff = requireAdmin(c);
    const { published_on } = await readJson(c, AdminListVersionCreate);
    const done = await inTx(db, (trx) => publishList(trx, actorOf(staff), published_on));
    const created = (await versions(db, done.publishedOn))[0];
    if (created === undefined) throw new Error('version_missing');
    return sendJson(c, AdminListVersion, created, CACHE_PRIVATE, 201);
  });
};
