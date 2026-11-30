import { AdminPosting, Me, TERMS_VERSION } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createInvite } from '../../../src/auth/invite.ts';
import { startSession } from '../../../src/auth/session.ts';
import { accountsApp, altchaPayload, codeFor } from '../../auth/app.ts';
import { jpeg, openUploads, type UploadsFixture } from '../../media/fixtures.ts';
import { describeAuthz } from './authz-table.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c WP2.4: GET and PUT /posting and its enforcement (owner Q11). While posting is paused, sign-up, a new review,
// a review edit, an upload, a photo's description and an import that creates reviews answer 503 `unavailable` and
// create nothing; sign-in, visits, reports, the export request and every delete still work; `/me` says `paused`.
// The row is read on every request, so reopening works on the next one.

let api: AdminApi;
let admin: Staff;
let mod: Staff;
let pub: ReturnType<typeof accountsApp>;
let up: UploadsFixture;
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
  admin = await api.staff('admin');
  mod = await api.staff('moderator');
  pub = accountsApp(api.p, { keys: api.keys });
  up = await openUploads(api.p);
}, 180_000);
afterAll(async () => {
  await up?.close();
  await api?.close();
});

describeAuthz(
  () => api,
  [
    { name: 'posting state', method: 'GET', path: '/api/admin/posting', staff: 200, adminOnly: false },
    {
      name: 'posting set',
      method: 'PUT',
      path: '/api/admin/posting',
      body: { state: 'open' },
      staff: 200,
      adminOnly: true,
    },
  ],
);

const put = (state: unknown) => admin.call('PUT', '/api/admin/posting', { state });
const postingAudits = () =>
  api.rows<{ actor_id: string; actor_kind: string; action: string; target_kind: string | null; detail: unknown }>(
    `SELECT actor_id, actor_kind, action, target_kind, detail FROM audit_log WHERE action LIKE 'posting.%' ORDER BY id`,
  );
const n = (table: string) => api.count(`SELECT count(*) AS n FROM ${table}`);

describe('GET and PUT /posting', () => {
  it('starts open with no stamps; a pause stamps who and when and writes one audit row', async () => {
    const start = AdminPosting.parse((await mod.call('GET', '/api/admin/posting')).body);
    expect(start).toEqual({ state: 'open', changed_at: null, changed_by_handle: null });
    expect(await postingAudits()).toEqual([]);

    const r = await put('paused');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const paused = AdminPosting.parse(r.body);
    expect(paused).toMatchObject({ state: 'paused', changed_by_handle: admin.handle });
    expect(paused.changed_at).not.toBeNull();
    expect(await postingAudits()).toEqual([
      { actor_id: admin.id, actor_kind: 'admin', action: 'posting.pause', target_kind: null, detail: {} },
    ]);
    expect(AdminPosting.parse((await mod.call('GET', '/api/admin/posting')).body)).toEqual(paused);
  });

  it('the same state again is a 200 with no new row and the same stamps', async () => {
    const before = AdminPosting.parse((await admin.call('GET', '/api/admin/posting')).body);
    const again = await put('paused');
    expect(again.status).toBe(200);
    expect(AdminPosting.parse(again.body)).toEqual(before);
    expect((await postingAudits()).length).toBe(1);
  });

  it('a moderator switching is 403 and a bad body 400; neither changes or logs anything', async () => {
    const before = AdminPosting.parse((await admin.call('GET', '/api/admin/posting')).body);
    expect((await mod.call('PUT', '/api/admin/posting', { state: 'open' })).status).toBe(403);
    for (const body of [{ state: 'closed' }, {}, { state: 'open', x: 1 }, { state: true }]) {
      expect((await admin.call('PUT', '/api/admin/posting', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(AdminPosting.parse((await admin.call('GET', '/api/admin/posting')).body)).toEqual(before);
    expect((await postingAudits()).length).toBe(1);
  });

  it('reopening writes one more row, and a read writes none', async () => {
    expect(AdminPosting.parse((await put('open')).body).state).toBe('open');
    expect((await postingAudits()).map((a) => a.action)).toEqual(['posting.pause', 'posting.open']);
    await admin.call('GET', '/api/admin/posting');
    expect((await postingAudits()).length).toBe(2);
  });
});

describe('the pause is enforced', () => {
  let museumA: string;
  let museumB: string;
  let m: { userId: string; handle: string; email: string; cookie: string; reviewId: string; visitB: string };
  let photoId: string;
  let signup: { body: Record<string, unknown>; peer: string };

  beforeAll(async () => {
    museumA = (await api.p.visible(20)).id;
    museumB = (await api.p.visible(21)).id;
    const r = await api.review(); // a member with a review of museum 5
    const user = (
      await api.p.owner.query<{ email: string }>('SELECT email::text AS email FROM app_user WHERE id = $1', [r.userId])
    ).rows[0] as { email: string };
    const cookie = (await startSession(api.p.db, { userId: r.userId, host: 'public', method: 'code', sentToken: null }))
      .token;
    const visitB = await api.p.addVisit(r.userId, museumB);
    m = { userId: r.userId, handle: r.handle, email: user.email, cookie, reviewId: r.reviewId, visitB };
    photoId = await api.photo(r.userId, r.museumId, null, 'pending_review');
    const invite = (await createInvite(api.p.db, api.keys, { maxUses: 1, days: 14 })).code;
    signup = {
      peer: '198.51.100.71',
      body: {
        invite,
        email: `pause.${process.pid}@example.org`,
        handle: `pause_${process.pid % 1000}`,
        display_name: 'Nieuw lid',
        age_confirmed: true,
        terms_version: TERMS_VERSION,
        locale: 'nl',
      },
    };
  });

  const rating = async () =>
    (await api.rows<{ rating: number }>('SELECT rating FROM review WHERE id = $1', [m.reviewId]))[0]?.rating;
  const alt = async () =>
    (await api.rows<{ alt_text: string | null }>('SELECT alt_text FROM media WHERE id = $1', [photoId]))[0]?.alt_text;
  const unavailable = async (res: Response) => {
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable' });
  };

  it('paused: sign-up, a new review, an edit, an upload and a photo description are 503 and create nothing', async () => {
    expect((await put('paused')).status).toBe(200);
    const altcha = await altchaPayload(pub.req); // refused before it is spent: the same solution works after the pause
    const counts = {
      users: await n('app_user'),
      codes: await n('email_code'),
      reviews: await n('review'),
      media: await n('media'),
      revisions: await n('review_revision'),
    };
    const before = await rating();

    await unavailable(await pub.req('/auth/signup', { peer: signup.peer, body: { ...signup.body, altcha } }));
    await unavailable(
      await pub.req('/reviews', {
        cookie: m.cookie,
        body: { museum_id: museumB, visit_id: m.visitB, rating: 5, body: 'Mooi.' },
      }),
    );
    await unavailable(
      await pub.req(`/reviews/${m.reviewId}`, { method: 'PATCH', cookie: m.cookie, body: { rating: 1 } }),
    );
    await unavailable(await up.create(m.cookie, { museumId: museumA, size: 1000 }));
    await unavailable(
      await pub.req(`/media/${photoId}`, {
        method: 'PATCH',
        cookie: m.cookie,
        body: { alt_text: 'Een foto van de gevel' },
      }),
    );

    expect({
      users: await n('app_user'),
      codes: await n('email_code'),
      reviews: await n('review'),
      media: await n('media'),
      revisions: await n('review_revision'),
    }).toEqual(counts);
    expect(await rating()).toBe(before);
    expect(await alt()).toBeNull();
    // The ALTCHA solution was not spent by the refused sign-up.
    signup.body.altcha = altcha;
  });

  it('paused: an import that creates reviews is 503 and stays pending; one without ratings still confirms', async () => {
    const museum = await api.p.visible(22);
    const other = await api.p.visible(23);
    const csv = (rows: string[]) => ['museum_id;datum;beoordeling;recensie', ...rows].join('\n');
    const preview = async (content: string) => {
      const r = await pub.req('/me/imports', { cookie: m.cookie, body: { format: 'csv', content } });
      expect(r.status).toBe(201);
      return ((await r.json()) as { id: string }).id;
    };
    const rated = await preview(csv([`${museum.id};2026-03-01;4;Fijn`]));
    const reviews = await n('review');
    await unavailable(
      await pub.req(`/me/imports/${rated}/confirm`, { cookie: m.cookie, body: { choose: [], skip: [] } }),
    );
    expect(await n('review')).toBe(reviews);
    expect((await api.rows<{ state: string }>('SELECT state FROM visit_import WHERE id = $1', [rated]))[0]?.state).toBe(
      'pending',
    );

    const plain = await preview(csv([`${other.id};2026-03-02;;`]));
    const ok = await pub.req(`/me/imports/${plain}/confirm`, { cookie: m.cookie, body: { choose: [], skip: [] } });
    expect(ok.status).toBe(200);
    expect(await n('review')).toBe(reviews);
  });

  it('paused: sign-in, a visit, a report, the export request, a delete and /me still work, and /me says paused', async () => {
    const mailed = await api.p.newMember();
    const sign = await pub.req('/auth/code', {
      peer: '198.51.100.72',
      body: { email: mailed.email, purpose: 'signin', altcha: await altchaPayload(pub.req), locale: 'nl' },
    });
    expect(sign.status).toBe(202);
    const verified = await pub.req('/auth/code/verify', {
      peer: '198.51.100.72',
      body: { email: mailed.email, purpose: 'signin', code: await codeFor(api.p, api.keys, mailed.email, 'signin') },
    });
    expect(verified.status).toBe(200);
    expect(Me.parse(await verified.json())).toMatchObject({ posting: 'paused', user: { handle: mailed.handle } });

    const museum = await api.p.visible(24);
    const visit = await pub.req('/me/visits', {
      cookie: m.cookie,
      body: { museum_id: museum.id, visited_on: '2026-04-01' },
    });
    expect(visit.status).toBe(201);

    const other = await api.review();
    const report = await pub.req('/reports', {
      peer: '198.51.100.73',
      body: {
        target_kind: 'review',
        target_id: other.reviewId,
        category: 'privacy',
        explanation: 'Dit bevat mijn adres.',
        name: 'Jan Notifier',
        email: `notifier.${process.pid}@example.org`,
        good_faith: true,
        altcha: await altchaPayload(pub.req),
        locale: 'nl',
      },
    });
    expect(report.status).toBe(202);

    expect([200, 201, 202]).toContain((await pub.req('/me/exports', { method: 'POST', cookie: m.cookie })).status);

    const me = await pub.req('/me', { cookie: m.cookie });
    expect(Me.parse(await me.json())).toMatchObject({ posting: 'paused', user: { handle: m.handle } });
    expect(Me.parse(await (await pub.req('/me')).json())).toEqual({ user: null, posting: 'paused' });

    // A delete is never paused: the member's own review goes, and with it nothing else is asked.
    const gone = await pub.req(`/reviews/${m.reviewId}`, { method: 'DELETE', cookie: m.cookie });
    expect(gone.status).toBe(204);
    expect(await api.count('SELECT count(*) AS n FROM review WHERE id = $1', [m.reviewId])).toBe(0);
  });

  it('reopened: everything works again on the next request, and /me says open', async () => {
    expect((await put('open')).status).toBe(200);
    expect((await postingAudits()).map((a) => a.action)).toEqual([
      'posting.pause',
      'posting.open',
      'posting.pause',
      'posting.open',
    ]);

    expect(Me.parse(await (await pub.req('/me')).json())).toEqual({ user: null, posting: 'open' });

    const made = await pub.req('/reviews', {
      cookie: m.cookie,
      body: { museum_id: museumB, visit_id: m.visitB, rating: 5, body: 'Mooi.' },
    });
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    const edited = await pub.req(`/reviews/${id}`, { method: 'PATCH', cookie: m.cookie, body: { rating: 3 } });
    expect(edited.status).toBe(200);

    const described = await pub.req(`/media/${photoId}`, {
      method: 'PATCH',
      cookie: m.cookie,
      body: { alt_text: 'Een foto van de gevel' },
    });
    expect(described.status).toBe(200);
    expect(await alt()).toBe('Een foto van de gevel');

    const upload = await up.create(m.cookie, { museumId: museumA, size: (await jpeg()).length });
    expect(upload.status).toBe(201);

    // The sign-up that was refused works with the very same ALTCHA solution.
    const signedUp = await pub.req('/auth/signup', { peer: signup.peer, body: signup.body });
    expect(signedUp.status).toBe(202);
  });
});

describe('the pause and what was started before it', () => {
  const unavailable = async (res: Response) => {
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable' });
  };

  it('a sign-up code requested while open and verified while paused is 503: no account, the invite unspent', async () => {
    const invite = await createInvite(api.p.db, api.keys, { maxUses: 1, days: 14 });
    const email = `late.${process.pid}@example.org`;
    const handle = `late_${process.pid % 1000}`;
    const peer = '198.51.100.81';
    const asked = await pub.req('/auth/signup', {
      peer,
      body: {
        invite: invite.code,
        email,
        handle,
        display_name: 'Laat lid',
        age_confirmed: true,
        terms_version: TERMS_VERSION,
        locale: 'nl',
        altcha: await altchaPayload(pub.req),
      },
    });
    expect(asked.status).toBe(202);
    const code = await codeFor(api.p, api.keys, email, 'signup');
    const users = await n('app_user');
    const uses = () => api.count('SELECT uses AS n FROM invite WHERE id = $1', [invite.id]);

    expect((await put('paused')).status).toBe(200);
    const verify = () => pub.req('/auth/code/verify', { peer, body: { email, purpose: 'signup', code } });
    await unavailable(await verify());
    expect(await n('app_user')).toBe(users);
    expect(await uses()).toBe(0);

    // The refusal rolled back: the same code and the same invite work once posting reopens.
    expect((await put('open')).status).toBe(200);
    const done = await verify();
    expect(done.status).toBe(200);
    expect(Me.parse(await done.json())).toMatchObject({ posting: 'open', user: { handle } });
    expect(await n('app_user')).toBe(users + 1);
    expect(await uses()).toBe(1);
  });

  it('paused: a display-name change is 503 and changes nothing; a settings-only change is 200', async () => {
    const member = await api.p.newMember();
    const cookie = (
      await startSession(api.p.db, { userId: member.id, host: 'public', method: 'code', sentToken: null })
    ).token;
    const name = async () =>
      (await api.rows<{ display_name: string }>('SELECT display_name FROM app_user WHERE id = $1', [member.id]))[0]
        ?.display_name;
    const before = await name();

    expect((await put('paused')).status).toBe(200);
    await unavailable(
      await pub.req('/me', { method: 'PATCH', cookie, peer: '198.51.100.82', body: { display_name: 'Nieuwe naam' } }),
    );
    expect(await name()).toBe(before);
    const settings = await pub.req('/me', {
      method: 'PATCH',
      cookie,
      body: { settings: { visits_visibility: 'public' } },
    });
    expect(settings.status).toBe(200);
    expect(Me.parse(await settings.json()).posting).toBe('paused');
    expect((await put('open')).status).toBe(200);
  });
});
