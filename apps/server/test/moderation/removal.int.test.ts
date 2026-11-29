import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActionRequest } from '@mjk/contracts';
import { http, passthrough } from 'msw';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { server } from '../../../../test/msw.setup.ts';
import { mediaPublishJob } from '../../src/media/publish.ts';
import type { R2Client } from '../../src/media/r2.ts';
import { mediaDeleteJob } from '../../src/media/remove.ts';
import { type Actor, takeAction } from '../../src/moderation/actions.ts';
import { openUploads, type UploadsFixture } from '../media/fixtures.ts';
import { dropBucket, listKeys, minioBucket, minioUrl, type Pending, pendingPhoto } from '../media/pending.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';

// P3c WP1.4 (A§12 "Removal"): a moderator's removal or rejection of a photo, then the worker's `media_delete`, on
// the MinIO stand-in: the variants, the original, the quarantine copies and the row go; a `law` ground blocks the
// hash, and the same bytes are then refused at `complete` with the neutral answer. Skipped locally when
// MJK_TEST_MINIO_URL is unset, a failure under CI.

if (minioUrl === '') {
  if (process.env.CI) {
    it('MJK_TEST_MINIO_URL is set in CI', () => {
      expect.fail('MJK_TEST_MINIO_URL must name the MinIO stand-in in CI');
    });
  } else {
    it.skip('removal on the MinIO stand-in (skipped: MJK_TEST_MINIO_URL is not set)', () => {});
  }
} else {
  describe('removal on the MinIO stand-in', () => {
    const origin = new URL(minioUrl).origin;
    const real = () => server.use(http.all(`${origin}/*`, () => passthrough()));
    let p: PassportDb;
    let f: UploadsFixture;
    let c: R2Client;
    let quarantine: string;
    let originals: string;
    let mod: Actor;
    const signal = new AbortController().signal;

    beforeAll(async () => {
      real();
      p = await openPassportDb();
      f = await openUploads(p);
      c = await minioBucket('mjk-mod');
      quarantine = await mkdtemp(join(tmpdir(), 'mjk-q-'));
      originals = await mkdtemp(join(tmpdir(), 'mjk-orig-'));
      mod = { id: (await p.newUser({ role: 'moderator' })).id, role: 'moderator' };
    }, 180_000);
    beforeEach(real);
    afterAll(async () => {
      real();
      if (c !== undefined) await dropBucket(c);
      await f?.close();
      await p?.close();
      for (const d of [quarantine, originals]) if (d !== undefined) await rm(d, { recursive: true, force: true });
    });

    const deps = () => ({ db: p.worker, env: {}, quarantineDir: quarantine, originalsDir: originals, r2: c });
    /** An approved photo: published to the bucket, its original in originals, its quarantine copies gone. */
    const published = async (): Promise<Pending> => {
      const ph = await pendingPhoto(p, quarantine);
      await mediaPublishJob(deps())({ media_id: ph.id }, { signal });
      expect(await onBucket(ph)).toEqual([...ph.keys].sort());
      expect(existsSync(join(originals, ph.id))).toBe(true);
      return ph;
    };
    const onBucket = async (ph: Pending) => (await listKeys(c)).filter((k) => ph.keys.includes(k));
    const act = async (req: Record<string, unknown>) => {
      const r = await p.db.transaction().execute((trx) => takeAction(trx, mod, ActionRequest.parse(req)));
      if (!r.ok) throw new Error(`refused: ${r.refusal}`);
      return r.action;
    };
    /** Runs the photo's queued media_delete job with its own payload. */
    const runDelete = async (id: string) => {
      const jobs = await p.owner.query<{ payload: unknown }>(
        `SELECT payload FROM job WHERE kind = 'media_delete' AND payload->>'media_id' = $1`,
        [id],
      );
      expect(jobs.rows).toHaveLength(1);
      await mediaDeleteJob(deps())(jobs.rows[0]?.payload, { signal });
    };
    const gone = async (ph: Pending) => {
      expect(await onBucket(ph)).toEqual([]);
      expect(existsSync(join(originals, ph.id))).toBe(false);
      expect(existsSync(join(quarantine, ph.id))).toBe(false);
      expect((await p.owner.query('SELECT 1 FROM media WHERE id = $1', [ph.id])).rowCount).toBe(0);
    };
    const blocked = async (sha: Buffer) =>
      (await p.owner.query('SELECT reason, moderation_action_id FROM blocked_hash WHERE sha256 = $1', [sha])).rows;
    const shaOf = (ph: Pending) =>
      p.owner
        .query<{ sha256: Buffer }>('SELECT sha256 FROM media WHERE id = $1', [ph.id])
        .then((r) => r.rows[0]?.sha256 as Buffer);
    /** Gives the photo a hash of its own (pendingPhoto's JPEG is the same bytes every time). */
    const ownHash = (ph: Pending) =>
      p.owner.query('UPDATE media SET sha256 = $2 WHERE id = $1', [ph.id, randomBytes(32)]);

    it('a law removal: everything goes, the hash is blocked with the action, the same bytes are refused', async () => {
      const ph = await published();
      const sha = await shaOf(ph);
      const action = await act({
        target_kind: 'media',
        target_id: ph.id,
        type: 'remove',
        ground_kind: 'law',
        ground_ref: 'copyright',
        facts: 'Een foto van een ander.',
      });
      await runDelete(ph.id);
      await gone(ph);
      expect(await blocked(sha)).toEqual([{ reason: 'copyright', moderation_action_id: action.id }]);

      const m = await p.newMember();
      const token = await f.t.signIn(m.id);
      const { id, done } = await f.upload(token, (await p.visible(0)).id, ph.original);
      expect(done.status).toBe(422);
      expect(await done.json()).toEqual({ error: 'invalid', fields: ['file'] });
      const row = await p.owner.query('SELECT state, error_code FROM media WHERE id = $1', [id]);
      expect(row.rows[0]).toEqual({ state: 'failed', error_code: 'upload_refused' });
    });

    it('a rejection of a pending photo deletes its quarantine copies and leaves nothing on the bucket', async () => {
      const ph = await pendingPhoto(p, quarantine, { trusted: false });
      await ownHash(ph);
      const sha = await shaOf(ph);
      expect(existsSync(join(quarantine, ph.id, 'upload'))).toBe(true);
      await act({
        target_kind: 'media',
        target_id: ph.id,
        type: 'reject',
        ground_kind: 'terms',
        ground_ref: 'recognisable_people',
        facts: 'Er staan herkenbare mensen op.',
      });
      await runDelete(ph.id);
      await gone(ph);
      expect(await blocked(sha)).toEqual([]);
    });

    it('a terms removal of a published photo blocks no hash', async () => {
      const ph = await published();
      await ownHash(ph);
      const sha = await shaOf(ph);
      const action = await act({
        target_kind: 'media',
        target_id: ph.id,
        type: 'remove',
        ground_kind: 'terms',
        ground_ref: 'off_topic',
        facts: 'Geen foto van het museum.',
      });
      await runDelete(ph.id);
      await gone(ph);
      expect(await blocked(sha)).toEqual([]);
      expect(
        (await p.owner.query('SELECT 1 FROM blocked_hash WHERE moderation_action_id = $1', [action.id])).rowCount,
      ).toBe(0);
    });
  });
}
