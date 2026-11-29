import { randomUUID } from 'node:crypto';
import { ActionResult, AdminActionList, ErrorBody } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c WP1.6: POST /actions and GET /actions through the admin host. Every target type, every refusal's status,
// the same file under other ids, the staff rules of a ban, and the list of one target's actions.

let api: AdminApi;
let mod: Staff;
let admin: Staff;
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
  mod = await api.staff('moderator');
  admin = await api.staff('admin');
}, 180_000);
afterAll(() => api?.close());

const TERMS = { ground_kind: 'terms', ground_ref: 'spam', facts: 'Reclame voor een webwinkel.' } as const;
const LAW = { ground_kind: 'law', ground_ref: 'copyright', facts: 'Een foto van een ander.' } as const;
const post = (who: Staff, body: unknown) => who.call('POST', '/api/admin/actions', body);
const stateOf = async (table: string, id: string) =>
  (await api.rows<{ state: string }>(`SELECT state FROM ${table} WHERE id = $1`, [id]))[0]?.state;
const userRow = async (id: string) =>
  (
    await api.rows<{ status: string; banned_until: Date | null; restricted: boolean }>(
      'SELECT status, banned_until, profile_restricted_at IS NOT NULL AS restricted FROM app_user WHERE id = $1',
      [id],
    )
  )[0];

describe('every target through the route', () => {
  it('a review: remove, then restore', async () => {
    const r = await api.review('Tekst.');
    const res = await post(mod, { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS });
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const body = ActionResult.parse(res.body);
    expect(body).toMatchObject({
      same_file: [],
      action: {
        type: 'remove',
        target_kind: 'review',
        actor_handle: mod.handle,
        affected_handle: r.handle,
        notice_id: null,
      },
    });
    expect(await stateOf('review', r.reviewId)).toBe('removed');

    const back = await post(mod, { target_kind: 'review', target_id: r.reviewId, type: 'restore' });
    expect(back.status).toBe(201);
    expect(ActionResult.parse(back.body).action).toMatchObject({ type: 'restore', ground_kind: null, facts: null });
    expect(await stateOf('review', r.reviewId)).toBe('visible');
  });

  it('a photo: reject while pending, remove once live', async () => {
    const r = await api.review();
    const pending = await api.photo(r.userId, r.museumId, r.reviewId, 'pending_review');
    const live = await api.photo(r.userId, r.museumId, r.reviewId, 'approved');
    const rejected = await post(mod, { target_kind: 'media', target_id: pending, type: 'reject', ...TERMS });
    expect(rejected.status).toBe(201);
    expect(ActionResult.parse(rejected.body).action).toMatchObject({ type: 'reject', target_kind: 'media' });
    expect(await stateOf('media', pending)).not.toBe('pending_review');
    const removed = await post(mod, { target_kind: 'media', target_id: live, type: 'remove', ...TERMS });
    expect(removed.status).toBe(201);
    expect(await stateOf('media', live)).not.toBe('approved');
    // A photo cannot be removed twice, nor an approved one rejected.
    expect((await post(mod, { target_kind: 'media', target_id: live, type: 'remove', ...TERMS })).status).toBe(409);
  });

  it('a profile: restrict, then restore', async () => {
    const r = await api.review();
    expect((await post(mod, { target_kind: 'profile', target_id: r.userId, type: 'restrict', ...TERMS })).status).toBe(
      201,
    );
    expect((await userRow(r.userId))?.restricted).toBe(true);
    expect((await post(mod, { target_kind: 'profile', target_id: r.userId, type: 'restrict', ...TERMS })).status).toBe(
      409,
    );
    expect((await post(mod, { target_kind: 'profile', target_id: r.userId, type: 'restore' })).status).toBe(201);
    expect((await userRow(r.userId))?.restricted).toBe(false);
  });

  it('a member: ban (with an end), then unban', async () => {
    const r = await api.review();
    const until = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const res = await post(mod, { target_kind: 'user', target_id: r.userId, type: 'ban', until, ...TERMS });
    expect(res.status).toBe(201);
    expect(ActionResult.parse(res.body).action.until).toBe(until);
    const u = await userRow(r.userId);
    expect(u?.status).toBe('banned');
    expect(u?.banned_until?.toISOString()).toBe(until);
    expect((await post(mod, { target_kind: 'user', target_id: r.userId, type: 'unban' })).status).toBe(201);
    expect((await userRow(r.userId))?.status).toBe('active');
  });
});

describe('refusals', () => {
  const refuse = async (who: Staff, body: unknown, status: number, error: string, fields?: string[]) => {
    const res = await post(who, body);
    expect(res.status, JSON.stringify(body)).toBe(status);
    expect(ErrorBody.parse(res.body)).toEqual(fields === undefined ? { error } : { error, fields });
    return res;
  };

  it('not_found → 404 for every target kind', async () => {
    for (const [kind, type, extra] of [
      ['review', 'remove', TERMS],
      ['media', 'remove', TERMS],
      ['profile', 'restore', {}],
      ['user', 'unban', {}],
    ] as const)
      await refuse(mod, { target_kind: kind, target_id: randomUUID(), type, ...extra }, 404, 'not_found');
  });

  it('a deleted member is not found', async () => {
    const u = await api.p.newUser({ status: 'deleted' });
    await refuse(mod, { target_kind: 'user', target_id: u.id, type: 'ban', ...TERMS }, 404, 'not_found');
  });

  it('state → 409', async () => {
    const r = await api.review();
    await refuse(mod, { target_kind: 'review', target_id: r.reviewId, type: 'restore' }, 409, 'conflict');
    await refuse(mod, { target_kind: 'user', target_id: r.userId, type: 'unban' }, 409, 'conflict');
    expect((await post(mod, { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS })).status).toBe(
      201,
    );
    await refuse(mod, { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS }, 409, 'conflict');
  });

  it('staff_target → 403, self → 409', async () => {
    const other = await api.staff('moderator');
    await refuse(mod, { target_kind: 'user', target_id: other.id, type: 'ban', ...TERMS }, 403, 'forbidden');
    await refuse(mod, { target_kind: 'user', target_id: admin.id, type: 'ban', ...TERMS }, 403, 'forbidden');
    await refuse(mod, { target_kind: 'user', target_id: mod.id, type: 'ban', ...TERMS }, 409, 'conflict');
    await refuse(admin, { target_kind: 'user', target_id: admin.id, type: 'ban', ...TERMS }, 409, 'conflict');
    expect((await userRow(other.id))?.status).toBe('active');
    expect((await userRow(admin.id))?.status).toBe('active');
  });

  it('an admin can ban a moderator, a moderator cannot', async () => {
    const victim = await api.staff('moderator');
    expect((await post(admin, { target_kind: 'user', target_id: victim.id, type: 'ban', ...TERMS })).status).toBe(201);
    expect((await userRow(victim.id))?.status).toBe('banned');
    expect((await post(admin, { target_kind: 'user', target_id: victim.id, type: 'unban' })).status).toBe(201);
  });

  it('until in the past → 422 with the field', async () => {
    const r = await api.review();
    const until = new Date(Date.now() - 3_600_000).toISOString();
    await refuse(mod, { target_kind: 'user', target_id: r.userId, type: 'ban', until, ...TERMS }, 422, 'invalid', [
      'until',
    ]);
    expect((await userRow(r.userId))?.status).toBe('active');
  });

  it('a request the contract refuses → 400 with the failing paths', async () => {
    const r = await api.review();
    const base = { target_kind: 'review', target_id: r.reviewId };
    await refuse(mod, { ...base, type: 'ban', ...TERMS }, 400, 'bad_request', ['type']);
    await refuse(mod, { ...base, type: 'remove' }, 400, 'bad_request', ['facts', 'ground_kind', 'ground_ref']);
    await refuse(mod, { ...base, type: 'restore', ...TERMS }, 400, 'bad_request', [
      'facts',
      'ground_kind',
      'ground_ref',
    ]);
    await refuse(mod, { ...base, type: 'remove', ...TERMS, ground_ref: 'nope' }, 400, 'bad_request', ['ground_ref']);
    await refuse(mod, { ...base, type: 'remove', ...TERMS, until: new Date().toISOString() }, 400, 'bad_request', [
      'until',
    ]);
    await refuse(mod, { ...base, target_id: 'nope', type: 'remove', ...TERMS }, 400, 'bad_request', ['target_id']);
    expect(await stateOf('review', r.reviewId)).toBe('visible');
  });
});

describe('the same file', () => {
  it('lists the other photos with the same hash, which stay for the moderator to remove', async () => {
    const r = await api.review();
    const a = await api.photo(r.userId, r.museumId, r.reviewId, 'approved');
    const b = await api.photo(r.userId, r.museumId, r.reviewId, 'approved');
    const gone = await api.photo(r.userId, r.museumId, r.reviewId, 'removed');
    await api.p.owner.query(
      `UPDATE media SET sha256 = (SELECT sha256 FROM media WHERE id = $1) WHERE id = ANY($2::uuid[])`,
      [a, [b, gone]],
    );
    const res = await post(mod, { target_kind: 'media', target_id: a, type: 'remove', ...LAW });
    expect(res.status).toBe(201);
    expect(ActionResult.parse(res.body).same_file).toEqual([b]);
    expect(await stateOf('media', b)).toBe('approved');
    expect(
      await api.count(
        'SELECT count(*) AS n FROM blocked_hash WHERE sha256 = (SELECT sha256 FROM media WHERE id = $1)',
        [a],
      ),
    ).toBe(1);
  });
});

describe('GET /actions', () => {
  it('lists one target’s actions newest first, with the handles', async () => {
    const r = await api.review();
    await post(mod, { target_kind: 'review', target_id: r.reviewId, type: 'remove', ...TERMS });
    await post(admin, { target_kind: 'review', target_id: r.reviewId, type: 'restore' });
    const res = await mod.call('GET', '/api/admin/actions', undefined, { query: `target=review:${r.reviewId}` });
    expect(res.status).toBe(200);
    const list = AdminActionList.parse(res.body);
    expect(list.items.map((a) => [a.type, a.actor_handle, a.affected_handle])).toEqual([
      ['restore', admin.handle, r.handle],
      ['remove', mod.handle, r.handle],
    ]);
    const other = await api.review();
    expect(
      AdminActionList.parse(
        (await mod.call('GET', '/api/admin/actions', undefined, { query: `target=review:${other.reviewId}` })).body,
      ).items,
    ).toEqual([]);
  });

  it('refuses a bad or missing target', async () => {
    for (const query of [
      '',
      'target=review',
      'target=review:nope',
      `target=thing:${randomUUID()}`,
      `target=review:${randomUUID().toUpperCase()}`,
    ]) {
      expect((await mod.call('GET', '/api/admin/actions', undefined, { query })).status, query).toBe(400);
    }
  });
});
