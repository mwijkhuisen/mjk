import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActionResult, AdminPhotoQueue, AdminQueueSummary } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pendingPhoto } from '../../media/pending.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c PR 2 (WP 2.2): the queue summary, the photo queue, a moderator's preview of a pending photo and its approval.
// The publish that follows an approval runs on the MinIO stand-in in test/moderation/approve.int.test.ts.

let api: AdminApi;
let mod: Staff;
let admin: Staff;
let quarantine: string;
useAccessCerts();
beforeAll(async () => {
  quarantine = await mkdtemp(join(tmpdir(), 'mjk-admin-q-'));
  api = await openAdminApi({ quarantineDir: quarantine });
  mod = await api.staff('moderator');
  admin = await api.staff('admin');
}, 180_000);
afterAll(async () => {
  await api?.close();
  if (quarantine !== undefined) await rm(quarantine, { recursive: true, force: true });
});

const waiting = (o: { attached?: boolean; state?: string } = {}) =>
  pendingPhoto(api.p, quarantine, { trusted: false, ...o });
const approve = (who: Staff, id: string) => who.call('POST', `/api/admin/media/${id}/approve`);
const publishJobs = (id: string) =>
  api.count(`SELECT count(*) AS n FROM job WHERE kind = 'media_publish' AND payload->>'media_id' = $1`, [id]);

describe('GET /queue and GET /queue/photos', () => {
  it('counts what waits, and only an admin sees the appeals', async () => {
    const r = await api.review();
    await api.notice({ target_id: r.reviewId, category: 'threat' });
    await api.notice({ target_id: r.reviewId, category: 'appeal', target_kind: 'notice' });
    const asMod = AdminQueueSummary.parse((await mod.call('GET', '/api/admin/queue')).body);
    expect(asMod.appeals).toBeNull();
    expect(asMod.notices.urgent).toBeGreaterThanOrEqual(1);
    const asAdmin = AdminQueueSummary.parse((await admin.call('GET', '/api/admin/queue')).body);
    expect(asAdmin.appeals?.count).toBeGreaterThanOrEqual(1);
  });

  it('counts the match queue as the list does: a row gone from its source is not in it', async () => {
    const run = (
      await api.rows<{ id: string }>(
        `INSERT INTO museum_sync_run (mode, outcome) VALUES ('sync', 'applied') RETURNING id`,
      )
    )[0] as { id: string };
    const count = async () =>
      AdminQueueSummary.parse((await admin.call('GET', '/api/admin/queue')).body).matches?.count;
    const before = await count();
    await api.rows(
      `INSERT INTO museum_source_row
         (source, external_id, payload, hash, run_id, match_state, match_reason, gone_since_run_id)
       VALUES ('wikidata', 'Q-queue-live', '{}', repeat('a', 64), $1, 'new', 'no_candidate', NULL),
              ('wikidata', 'Q-queue-gone', '{}', repeat('b', 64), $1, 'new', 'no_candidate', $1)`,
      [run.id],
    );
    expect(await count()).toBe((before ?? 0) + 1);
  });

  it('lists waiting photos oldest first, by cursor, without drafts or a banned author', async () => {
    const a = await waiting();
    const b = await waiting();
    const draft = await waiting({ attached: false });
    const banned = await waiting();
    await api.p.owner.query(`UPDATE app_user SET status = 'banned' WHERE id = $1`, [banned.userId]);
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 50; i++) {
      const page = AdminPhotoQueue.parse(
        (
          await mod.call('GET', '/api/admin/queue/photos', undefined, {
            query: `limit=1${cursor === undefined ? '' : `&cursor=${cursor}`}`,
          })
        ).body,
      );
      ids.push(...page.items.map((p) => p.id));
      if (page.next_cursor === null) break;
      cursor = page.next_cursor;
    }
    expect(ids.indexOf(a.id)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(a.id)).toBeLessThan(ids.indexOf(b.id));
    expect(ids).not.toContain(draft.id);
    expect(ids).not.toContain(banned.id);
    const res = await mod.call('GET', '/api/admin/queue/photos', undefined, { query: 'cursor=not-a-uuid' });
    expect(res.status).toBe(400);
  });
});

describe('GET /media/:id/preview', () => {
  it('serves a pending photo to staff with the author preview headers', async () => {
    const photo = await waiting();
    for (const who of [mod, admin]) {
      const res = await who.call('GET', `/api/admin/media/${photo.id}/preview`, undefined, { query: 'w=1200' });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/webp');
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    }
  });

  it('is a 404 for a photo that is not pending, an unknown id or a bad id, and a 400 for a bad width', async () => {
    const photo = await waiting();
    await api.p.owner.query(`UPDATE media SET state = 'approved' WHERE id = $1`, [photo.id]);
    expect((await mod.call('GET', `/api/admin/media/${photo.id}/preview`)).status).toBe(404);
    expect((await mod.call('GET', `/api/admin/media/${randomUUID()}/preview`)).status).toBe(404);
    expect((await mod.call('GET', '/api/admin/media/x/preview')).status).toBe(404);
    const other = await waiting();
    expect((await mod.call('GET', `/api/admin/media/${other.id}/preview`, undefined, { query: 'w=50' })).status).toBe(
      400,
    );
  });
});

describe('POST /media/:id/approve', () => {
  it('names the moderator, writes the approve action and one audit row, and queues the publish', async () => {
    const photo = await waiting();
    const res = await approve(mod, photo.id);
    expect(res.status).toBe(201);
    const body = ActionResult.parse(res.body);
    expect(body.action).toMatchObject({
      type: 'approve',
      target_kind: 'media',
      target_id: photo.id,
      ground_kind: null,
    });
    const [row] = await api.rows<{ decided_by: string; state: string }>(
      'SELECT decided_by, state FROM media WHERE id = $1',
      [photo.id],
    );
    expect(row).toEqual({ decided_by: mod.id, state: 'pending_review' });
    expect(await publishJobs(photo.id)).toBe(1);
    expect(
      await api.count(`SELECT count(*) AS n FROM audit_log WHERE action = 'moderation.approve' AND target_id = $1`, [
        photo.id,
      ]),
    ).toBe(1);
    // An approval has no statement of reasons, so no mail.
    expect(
      await api.count(`SELECT count(*) AS n FROM job WHERE kind = 'mail_moderation' AND payload->>'id' = $1`, [
        body.action.id,
      ]),
    ).toBe(0);
  });

  it('refuses a second approval, a draft, a banned author, an approved photo, the actor`s own and an unknown id', async () => {
    const twice = await waiting();
    expect((await approve(mod, twice.id)).status).toBe(201);
    expect((await approve(admin, twice.id)).status).toBe(409);
    expect(await publishJobs(twice.id)).toBe(1);

    const draft = await waiting({ attached: false });
    expect((await approve(mod, draft.id)).status).toBe(409);
    const banned = await waiting();
    await api.p.owner.query(`UPDATE app_user SET status = 'banned' WHERE id = $1`, [banned.userId]);
    expect((await approve(mod, banned.id)).status).toBe(409);
    const done = await waiting();
    await api.p.owner.query(`UPDATE media SET state = 'approved' WHERE id = $1`, [done.id]);
    expect((await approve(mod, done.id)).status).toBe(409);

    // One's own photo: `self` is checked before the state.
    const own = await api.photo(mod.id, (await api.p.visible(3)).id, null);
    expect((await approve(mod, own)).status).toBe(409);
    expect((await approve(mod, randomUUID())).status).toBe(404);

    for (const id of [draft.id, banned.id, done.id, own]) {
      expect(await api.count('SELECT count(*) AS n FROM moderation_action WHERE target_id = $1', [id])).toBe(0);
    }
  });

  it('after a failed publish a photo can be approved again: the new moderator, a new action and one new job', async () => {
    const photo = await waiting();
    expect((await approve(mod, photo.id)).status).toBe(201);
    const setJobs = (state: string) =>
      api.p.owner.query(`UPDATE job SET state = $2 WHERE kind = 'media_publish' AND payload->>'media_id' = $1`, [
        photo.id,
        state,
      ]);

    // A running publish still counts as live.
    await setJobs('running');
    expect((await approve(admin, photo.id)).status).toBe(409);
    expect(await publishJobs(photo.id)).toBe(1);

    await setJobs('failed');
    const again = await approve(admin, photo.id);
    expect(again.status).toBe(201);
    expect(ActionResult.parse(again.body).action).toMatchObject({ type: 'approve', target_id: photo.id });
    expect(await publishJobs(photo.id)).toBe(2);
    expect(
      await api.count(
        `SELECT count(*) AS n FROM job WHERE kind = 'media_publish' AND payload->>'media_id' = $1 AND state = 'queued'`,
        [photo.id],
      ),
    ).toBe(1);
    const [row] = await api.rows<{ decided_by: string }>('SELECT decided_by FROM media WHERE id = $1', [photo.id]);
    expect(row?.decided_by).toBe(admin.id);
    expect(
      await api.count(`SELECT count(*) AS n FROM moderation_action WHERE target_id = $1 AND type = 'approve'`, [
        photo.id,
      ]),
    ).toBe(2);

    // The new job is live again: a third approval is a 409.
    expect((await approve(mod, photo.id)).status).toBe(409);
    expect(await publishJobs(photo.id)).toBe(2);
  });
});
