import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { http, passthrough } from 'msw';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { server } from '../../../../test/msw.setup.ts';
import { silentLogger } from '../../src/lib/log.ts';
import { mediaPublishJob } from '../../src/media/publish.ts';
import type { R2Client } from '../../src/media/r2.ts';
import { type Actor, takeAction } from '../../src/moderation/actions.ts';
import { dropBucket, listKeys, minioBucket, minioUrl, type Pending, pendingPhoto } from '../media/pending.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';

// P3c PR 2 (WP 2.2; PHASES P3c: "approving it uploads its variants to the bucket and publishes it", the trust rule
// on approval): a moderator approves an untrusted member's photo through takeAction (as mjk_api), then the worker's
// media_publish (as mjk_worker) uploads its variants to the MinIO stand-in, writes its original and approves it;
// the owner's third approved photo on an account of 14 days promotes them, unless a hold stands. Skipped locally
// when MJK_TEST_MINIO_URL is unset, a failure under CI.

if (minioUrl === '') {
  if (process.env.CI) {
    it('MJK_TEST_MINIO_URL is set in CI', () => {
      expect.fail('MJK_TEST_MINIO_URL must name the MinIO stand-in in CI');
    });
  } else {
    it.skip('approval on the MinIO stand-in (skipped: MJK_TEST_MINIO_URL is not set)', () => {});
  }
} else {
  describe('a moderator approval, then media_publish, on the MinIO stand-in', () => {
    const origin = new URL(minioUrl).origin;
    const real = () => server.use(http.all(`${origin}/*`, () => passthrough()));
    let p: PassportDb;
    let c: R2Client;
    let quarantine: string;
    let originals: string;
    let mod: Actor;
    const signal = new AbortController().signal;

    beforeAll(async () => {
      real();
      p = await openPassportDb();
      c = await minioBucket('mjk-appr');
      quarantine = await mkdtemp(join(tmpdir(), 'mjk-q-'));
      originals = await mkdtemp(join(tmpdir(), 'mjk-orig-'));
      mod = { id: (await p.newUser({ role: 'moderator' })).id, role: 'moderator' };
    }, 180_000);
    beforeEach(real);
    afterAll(async () => {
      real();
      if (c !== undefined) await dropBucket(c);
      await p?.close();
      for (const d of [quarantine, originals]) if (d !== undefined) await rm(d, { recursive: true, force: true });
    });

    const publish = (id: string) =>
      mediaPublishJob({ db: p.worker, env: {}, quarantineDir: quarantine, originalsDir: originals, r2: c })(
        { media_id: id },
        { signal },
      );
    const approve = (id: string) =>
      p.db
        .transaction()
        .execute((trx) => takeAction(trx, mod, { target_kind: 'media', target_id: id, type: 'approve' }));
    const row = async (id: string) =>
      (
        await p.owner.query<{ state: string; decided_by: string | null; decided: boolean }>(
          'SELECT state, decided_by, decided_at IS NOT NULL AS decided FROM media WHERE id = $1',
          [id],
        )
      ).rows[0];
    const onBucket = async (ph: Pending) => (await listKeys(c)).filter((k) => ph.keys.includes(k)).sort();
    const trustOf = async (userId: string) =>
      (
        await p.owner.query<{ trusted: boolean }>(
          'SELECT trusted_at IS NOT NULL AS trusted FROM app_user WHERE id = $1',
          [userId],
        )
      ).rows[0]?.trusted;
    /** Ages the account and gives it `n` approved photos besides the one under test. */
    const history = async (userId: string, days: number, approved: number) => {
      await p.owner.query(`UPDATE app_user SET created_at = now() - make_interval(days => $2) WHERE id = $1`, [
        userId,
        days,
      ]);
      for (let i = 0; i < approved; i++) {
        await p.owner.query(
          `INSERT INTO media (user_id, museum_id, type, state, declared_size, chunk_count, sha256, width, height,
             public_key, consents_at, decided_at)
           SELECT user_id, museum_id, type, 'approved', declared_size, 1, sha256(convert_to(gen_random_uuid()::text, 'UTF8')),
             width, height, replace(gen_random_uuid()::text, '-', ''), now(), now()
             FROM media WHERE user_id = $1 LIMIT 1`,
          [userId],
        );
      }
    };

    it('an untrusted member`s photo waits until a moderator approves it, then lands on the bucket', async () => {
      const ph = await pendingPhoto(p, quarantine, { trusted: false });
      await publish(ph.id);
      expect(await row(ph.id)).toEqual({ state: 'pending_review', decided_by: null, decided: false });
      expect(await onBucket(ph)).toEqual([]);

      const outcome = await approve(ph.id);
      expect(outcome.ok).toBe(true);
      await publish(ph.id);
      expect(await row(ph.id)).toEqual({ state: 'approved', decided_by: mod.id, decided: true });
      expect(await onBucket(ph)).toEqual([...ph.keys].sort());
      expect(existsSync(join(originals, ph.id))).toBe(true);
      expect(existsSync(join(quarantine, ph.id))).toBe(false);
    });

    it('an approved photo of a member banned before the publish stays off the bucket', async () => {
      const ph = await pendingPhoto(p, quarantine, { trusted: false });
      expect((await approve(ph.id)).ok).toBe(true);
      await p.owner.query(`UPDATE app_user SET status = 'banned' WHERE id = $1`, [ph.userId]);
      await publish(ph.id);
      expect((await row(ph.id))?.state).toBe('pending_review');
      expect(await onBucket(ph)).toEqual([]);
      expect(existsSync(join(originals, ph.id))).toBe(false);
    });

    it('the third approved photo of a 14-day-old account promotes its owner, with an automatic audit row', async () => {
      const ph = await pendingPhoto(p, quarantine, { trusted: false });
      await history(ph.userId, 14, 2);
      expect((await approve(ph.id)).ok).toBe(true);
      await publish(ph.id);
      expect(await trustOf(ph.userId)).toBe(true);
      const audit = await p.owner.query<{ detail: unknown }>(
        `SELECT detail FROM audit_log WHERE action = 'user.trust' AND actor_kind = 'system' AND target_id = $1`,
        [ph.userId],
      );
      expect(audit.rows.map((r) => r.detail)).toEqual([{ automatic: true }]);
    });

    it('a failed promotion after an approval logs trust_promote_failed once and does not fail the job', async () => {
      const ph = await pendingPhoto(p, quarantine, { trusted: false });
      await history(ph.userId, 14, 2);
      expect((await approve(ph.id)).ok).toBe(true);
      const warned: string[] = [];
      const logger = { ...silentLogger, warn: (_: unknown, msg: string) => void warned.push(msg) };
      await p.owner.query('REVOKE EXECUTE ON FUNCTION public.promote_trusted_members(uuid) FROM mjk_worker');
      try {
        await mediaPublishJob({
          db: p.worker,
          env: {},
          quarantineDir: quarantine,
          originalsDir: originals,
          r2: c,
          logger,
        })({ media_id: ph.id }, { signal });
      } finally {
        await p.owner.query('GRANT EXECUTE ON FUNCTION public.promote_trusted_members(uuid) TO mjk_worker');
      }
      expect((await row(ph.id))?.state).toBe('approved');
      expect(await trustOf(ph.userId)).toBe(false);
      expect(warned).toEqual(['trust_promote_failed']);
    });

    it('no promotion on approval for a 13-day-old account, a second photo, or a member under a hold', async () => {
      const young = await pendingPhoto(p, quarantine, { trusted: false });
      await history(young.userId, 13, 2);
      const few = await pendingPhoto(p, quarantine, { trusted: false });
      await history(few.userId, 30, 1);
      const held = await pendingPhoto(p, quarantine, { trusted: false });
      await history(held.userId, 30, 2);
      await p.owner.query('UPDATE app_user SET trust_hold_at = now() WHERE id = $1', [held.userId]);
      for (const ph of [young, few, held]) {
        expect((await approve(ph.id)).ok).toBe(true);
        await publish(ph.id);
        expect((await row(ph.id))?.state).toBe('approved');
        expect(await trustOf(ph.userId)).toBe(false);
      }
    });
  });
}
