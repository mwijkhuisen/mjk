import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pendingPhoto } from '../media/pending.ts';
import type { PassportDb } from '../passport/fixtures.ts';

// A member with a row in EVERY column the deletion walk knows (walk.ts): every foreign key to app_user, every bare
// and polymorphic user-id column, and a job payload, an email-change code and an audit detail that name them. Shared
// by walk.int.test.ts (the deletion) and export-coverage.int.test.ts (the export). The rows "about others" (a photo
// the member decided, an action they took) belong to a bystander, so deleting the member never touches the bystander.

export type WalkMember = {
  userId: string;
  email: string;
  handle: string;
  bystanderId: string;
  reviewId: string;
  photoId: string;
  exportId: string;
};

let seq = 0;
const GROUND = [`'terms'`, `'other_terms'`, `'Feiten'`].join(', ');

/** `posting`: the one posting row names this member (only one member can). */
export async function walkMember(
  p: PassportDb,
  dirs: { quarantine: string; exportsDir: string },
  o: { posting?: boolean } = {},
): Promise<WalkMember> {
  const n = ++seq;
  const q = async (text: string, params: unknown[] = []) => (await p.owner.query(text, params)).rows;
  const id1 = async (text: string, params: unknown[]) => ((await q(text, params))[0] as { id: string }).id;
  const ph = await pendingPhoto(p, dirs.quarantine, { trusted: false });
  const u = ph.userId;
  const [user] = (await q('SELECT email, handle FROM app_user WHERE id = $1', [u])) as {
    email: string;
    handle: string;
  }[];
  if (user === undefined || ph.reviewId === null) throw new Error('walk fixture');
  const by = (await p.newMember()).id;
  // Distinct museums per member: a museum holds one pending change per field.
  const museum = async (k: number) => (await p.visible(10 + 6 * n + k)).id;

  // The member's own rows.
  const visit2 = await p.addVisit(u, await museum(0), { on: '2026-06-01' });
  await q(`INSERT INTO review_revision (review_id, rating, body) VALUES ($1, 3, 'Eerder geschreven')`, [ph.reviewId]);
  await q(`INSERT INTO review (user_id, museum_id, visit_id, rating, state) VALUES ($1, $2, $3, 2, 'removed')`, [
    u,
    await museum(0),
    visit2,
  ]);
  await p.addWishlist(u, await museum(1));
  await q(
    `INSERT INTO session (id, user_id, host, method, expires_at, absolute_expires_at)
     VALUES ($1, $2, 'public', 'code', now() + interval '1 day', now() + interval '2 days')`,
    [randomBytes(32), u],
  );
  await q(
    `INSERT INTO passkey (credential_id, user_id, public_key, backed_up, name, transports)
     VALUES ($1, $2, $3, true, 'Laptop', '{internal}')`,
    [randomBytes(16), u, randomBytes(64)],
  );
  await q(`INSERT INTO visit_import (user_id, format, rows) VALUES ($1, 'csv', '[]')`, [u]);
  const exportId = await id1(`INSERT INTO data_export (user_id, state) VALUES ($1, 'queued') RETURNING id`, [u]);
  await mkdir(join(dirs.exportsDir, exportId), { recursive: true });
  await q(
    `INSERT INTO email_code (email, purpose, code_hmac, expires_at) VALUES ($1, 'signin', $2, now() + interval '10 minutes')`,
    [user.email, randomBytes(32)],
  );
  // An email-change code: it sits under the new address and names the member only inside `pending`.
  await q(
    `INSERT INTO email_code (email, purpose, code_hmac, pending, expires_at)
     VALUES ($1, 'email_change', $2, $3::jsonb, now() + interval '10 minutes')`,
    [`new${n}.${process.pid}@example.org`, randomBytes(32), JSON.stringify({ user_id: u })],
  );
  await q(`INSERT INTO content_ip_log (user_id, target_kind, target_id, ip) VALUES ($1, 'review', $2, '192.0.2.7')`, [
    u,
    ph.reviewId,
  ]);
  // The sign-up row: the member's id is the target.
  await q(`INSERT INTO content_ip_log (user_id, target_kind, target_id, ip) VALUES ($1, 'app_user', $1, '192.0.2.8')`, [
    u,
  ]);
  await q(
    `INSERT INTO museum_change (museum_id, field, new, origin, state, reporter_id, note)
     VALUES ($1, 'website', '"https://x.test"', 'report', 'pending', $2, 'Mijn notitie')`,
    [await museum(2), u],
  );
  await q(
    `INSERT INTO notice (target_kind, target_id, category, explanation, notifier_name, notifier_email, good_faith, locale)
     VALUES ('review', gen_random_uuid(), 'terms', 'Dit klopt niet', 'Naam', $1, true, 'nl')`,
    [user.email],
  );
  await q(`INSERT INTO job (kind, payload) VALUES ('mail_export', $1)`, [
    JSON.stringify({ user_id: u, export_id: exportId, locale: 'nl' }),
  ]);

  // About the member: notices and actions with their id as target (kept on purpose), actions with them as the
  // affected member, an approval (not a statement).
  await q(
    `INSERT INTO notice (target_kind, target_id, category, explanation, notifier_name, notifier_email, good_faith, locale,
       decision, decided_at)
     VALUES ('profile', $1, 'privacy', 'Over dit profiel', 'Vreemde', $2, true, 'nl', 'no_action', now())`,
    [u, `stranger${n}.${process.pid}@example.org`],
  );
  for (const [kind, type] of [
    ['user', 'ban'],
    ['profile', 'restrict'],
  ] as const)
    await q(
      `INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type, ground_kind, ground_ref, facts, actor_id)
       VALUES ($1, $2, $2, $3, ${GROUND}, $4)`,
      [kind, u, type, by],
    );
  await q(
    `INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type, ground_kind, ground_ref, facts, actor_id)
     VALUES ('review', $1, $2, 'remove', ${GROUND}, $3)`,
    [ph.reviewId, u, by],
  );
  await q(
    `INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type, actor_id)
     VALUES ('media', $1, $2, 'approve', $3)`,
    [ph.id, u, by],
  );

  // Audit rows by the member and about them (ids only; the detail names the member too).
  await q(
    `INSERT INTO audit_log (actor_id, actor_kind, action, detail) VALUES ($1, 'user', 'test.by_member', $2::jsonb)`,
    [u, JSON.stringify({ user_id: u })],
  );
  for (const kind of ['user', 'profile'])
    await q(
      `INSERT INTO audit_log (actor_kind, action, target_kind, target_id) VALUES ('system', 'test.about', $1, $2)`,
      [kind, u],
    );

  // The member as staff: an action, an invite, a decided change, a published list, a decided photo, the posting row.
  const bystanderPhoto = await id1(
    `INSERT INTO media (user_id, museum_id, type, state, declared_size, chunk_count, sha256, width, height, public_key,
       consents_at, decided_by, decided_at)
     VALUES ($1, $2, 'image/jpeg', 'approved', 10, 1, $3, 640, 480, $4, now(), $5, now()) RETURNING id`,
    [by, await museum(3), randomBytes(32), randomBytes(16).toString('hex'), u],
  );
  await q(
    `INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type, actor_id)
     VALUES ('media', $1, $2, 'approve', $3)`,
    [bystanderPhoto, by, u],
  );
  await q(`INSERT INTO invite (code_hmac, created_by) VALUES ($1, $2)`, [randomBytes(32), u]);
  await q(
    `INSERT INTO museum_change (museum_id, field, new, origin, state, decided_by, decided_at)
     VALUES ($1, 'website', '"https://y.test"', 'admin', 'applied', $2, now())`,
    [await museum(4), u],
  );
  // Long before the real lists, so it is never the newest.
  await q(`INSERT INTO mk_list_version (published_on, published_by) VALUES (date '2000-01-01' + $1::int, $2)`, [n, u]);
  if (o.posting === true) await q(`UPDATE posting SET state = 'open', changed_at = now(), changed_by = $1`, [u]);

  return {
    userId: u,
    email: user.email,
    handle: user.handle,
    bystanderId: by,
    reviewId: ph.reviewId,
    photoId: ph.id,
    exportId,
  };
}
