import { randomUUID } from 'node:crypto';
import { AdminInviteCreated, AdminInviteList, TERMS_VERSION } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inviteHmac } from '../../../src/auth/invite.ts';
import { accountsApp, altchaPayload, codeFor } from '../../auth/app.ts';
import { describeAuthz } from './authz-table.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c WP2.4: GET, POST and DELETE /invites (A§9, A§14), admins only. The code is in the 201 answer once and nowhere
// else; the table holds its HMAC only; a mailed invite queues one sealed job in the same transaction; the invite
// signs a member up and a revoked one does not; one audit row per write, none for a refusal or a read.

let api: AdminApi;
let admin: Staff;
let pub: ReturnType<typeof accountsApp>;
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
  admin = await api.staff('admin');
  pub = accountsApp(api.p, { keys: api.keys });
}, 180_000);
afterAll(() => api?.close());

const ID = randomUUID();
describeAuthz(
  () => api,
  [
    { name: 'invite list', method: 'GET', path: '/api/admin/invites', staff: 200, adminOnly: true },
    {
      name: 'invite create',
      method: 'POST',
      path: '/api/admin/invites',
      body: { uses: 1 },
      staff: 201,
      adminOnly: true,
    },
    { name: 'invite revoke', method: 'DELETE', path: `/api/admin/invites/${ID}`, staff: 404, adminOnly: true },
  ],
);

const create = (body: unknown = {}) => admin.call('POST', '/api/admin/invites', body);
const made = async (body: unknown = {}) => {
  const r = await create(body);
  expect(r.status).toBe(201);
  return AdminInviteCreated.parse(r.body);
};
const totalAudit = () => api.count('SELECT count(*) AS n FROM audit_log');
const inviteAudits = (id: string) =>
  api.rows<{ actor_id: string; actor_kind: string; action: string; detail: Record<string, unknown> }>(
    `SELECT actor_id, actor_kind, action, detail FROM audit_log WHERE target_id = $1 ORDER BY id`,
    [id],
  );

describe('POST /invites', () => {
  it('answers 201 with the code once, the defaults and createdBy; the table holds only the HMAC', async () => {
    const before = await totalAudit();
    const r = await create({});
    expect(r.status).toBe(201);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const inv = AdminInviteCreated.parse(r.body);
    expect(inv.max_uses).toBe(1);
    const days = (new Date(inv.expires_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThan(14.1);

    const row = (
      await api.rows<{ code_hmac: Buffer; created_by: string; uses: number; as_text: string }>(
        'SELECT code_hmac, created_by, uses, row_to_json(i)::text AS as_text FROM invite i WHERE id = $1',
        [inv.id],
      )
    )[0];
    expect(row?.code_hmac.equals(inviteHmac(api.keys, inv.code))).toBe(true);
    expect(row?.created_by).toBe(admin.id);
    expect(row?.uses).toBe(0);
    // No column holds the code, in any spelling the row would print.
    expect(row?.as_text).not.toContain(inv.code);

    // The audit row names the counts and the id, never the code.
    expect(await totalAudit()).toBe(before + 1);
    const audit = await inviteAudits(inv.id);
    expect(audit).toEqual([
      {
        actor_id: admin.id,
        actor_kind: 'admin',
        action: 'invite.create',
        detail: { max_uses: 1, days: 14, mailed: false },
      },
    ]);
    expect(JSON.stringify(audit)).not.toContain(inv.code);

    // Nothing else shows it again: not the list, not another read.
    const list = await admin.call('GET', '/api/admin/invites');
    expect(JSON.stringify(list.body)).not.toContain(inv.code);
    expect(JSON.stringify(list.body)).not.toMatch(/code|hmac/i);
  });

  it('takes uses, days, a note and a locale; with an address it queues one sealed mail_invite job in the same transaction', async () => {
    const to = `invited.${process.pid}@example.org`;
    const jobsBefore = await api.count(`SELECT count(*) AS n FROM job WHERE kind = 'mail_invite'`);
    const before = await totalAudit();
    const inv = await made({ uses: 3, days: 30, note: 'voor de test', email: to, locale: 'en' });
    expect(inv.max_uses).toBe(3);
    expect(await api.count(`SELECT count(*) AS n FROM job WHERE kind = 'mail_invite'`)).toBe(jobsBefore + 1);
    const job = (
      await api.rows<{ payload: Record<string, string>; text: string }>(
        `SELECT payload, payload::text AS text FROM job WHERE kind = 'mail_invite' ORDER BY id DESC LIMIT 1`,
      )
    )[0];
    expect(job?.payload).toMatchObject({ invite_id: inv.id, locale: 'en' });
    expect(job?.text).not.toContain(inv.code);
    expect(job?.text).not.toContain(to);
    expect(await totalAudit()).toBe(before + 1);
    expect((await inviteAudits(inv.id))[0]?.detail).toEqual({ max_uses: 3, days: 30, mailed: true });
    const note = (await api.rows<{ note: string }>('SELECT note FROM invite WHERE id = $1', [inv.id]))[0]?.note;
    expect(note).toBe('voor de test');
  });

  it('a bad body is a 400 and creates nothing: counts, a note with an @ or a control character, an address, a locale', async () => {
    const invites = await api.count('SELECT count(*) AS n FROM invite');
    const before = await totalAudit();
    const bad: unknown[] = [
      { uses: 0 },
      { uses: 1001 },
      { days: 0 },
      { days: 366 },
      { uses: 1.5 },
      { note: 'mail me@example.org' },
      { note: 'a\u0000b' },
      { note: 'a\nb' },
      { note: '' },
      { note: 'x'.repeat(201) },
      { email: 'not-an-address' },
      { locale: 'de' },
      { code: 'ABCD' },
    ];
    for (const body of bad) expect((await create(body)).status, JSON.stringify(body)).toBe(400);
    expect((await admin.call('POST', '/api/admin/invites')).status).toBe(400);
    expect(await api.count('SELECT count(*) AS n FROM invite')).toBe(invites);
    expect(await totalAudit()).toBe(before);
  });

  it('the invite signs a member up; the used-up one does not', async () => {
    const inv = await made({ uses: 1 });
    const who = { email: `via.invite.${process.pid}@example.org`, handle: `via_invite_${process.pid % 1000}` };
    const body = (invite: string, email: string, handle: string, altcha: string) => ({
      invite,
      email,
      handle,
      display_name: 'Nieuw lid',
      age_confirmed: true,
      terms_version: TERMS_VERSION,
      altcha,
      locale: 'nl',
    });
    const up = await pub.req('/auth/signup', {
      peer: '198.51.100.31',
      body: body(inv.code, who.email, who.handle, await altchaPayload(pub.req)),
    });
    expect(up.status).toBe(202);
    const verified = await pub.req('/auth/code/verify', {
      peer: '198.51.100.31',
      body: { email: who.email, purpose: 'signup', code: await codeFor(api.p, api.keys, who.email, 'signup') },
    });
    expect(verified.status).toBe(200);
    expect(await api.count('SELECT count(*) AS n FROM app_user WHERE email = $1', [who.email])).toBe(1);
    // The single use is spent: the list says so, and a second sign-up is refused.
    const used = AdminInviteList.parse((await admin.call('GET', '/api/admin/invites')).body).items.find(
      (i) => i.id === inv.id,
    );
    expect(used).toMatchObject({ uses: 1, state: 'used' });
    const again = await pub.req('/auth/signup', {
      peer: '198.51.100.32',
      body: body(inv.code, `second.${who.email}`, `${who.handle}2`, await altchaPayload(pub.req)),
    });
    expect(again.status).toBe(403);
  });
});

describe('DELETE /invites/:id', () => {
  it('expires an open invite now (204), writes one audit row, and the code no longer signs anyone up', async () => {
    const inv = await made({ uses: 2 });
    const before = await totalAudit();
    const r = await admin.call('DELETE', `/api/admin/invites/${inv.id}`);
    expect(r.status).toBe(204);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(await totalAudit()).toBe(before + 1);
    expect((await inviteAudits(inv.id)).map((a) => [a.action, a.actor_kind])).toEqual([
      ['invite.create', 'admin'],
      ['invite.revoke', 'admin'],
    ]);
    // Nothing is deleted: the row is there, expired.
    const row = (
      await api.rows<{ expired: boolean }>('SELECT expires_at <= now() AS expired FROM invite WHERE id = $1', [inv.id])
    )[0];
    expect(row?.expired).toBe(true);
    const item = AdminInviteList.parse((await admin.call('GET', '/api/admin/invites')).body).items.find(
      (i) => i.id === inv.id,
    );
    expect(item?.state).toBe('expired');

    const who = { email: `revoked.${process.pid}@example.org`, handle: `revoked_${process.pid % 1000}` };
    const up = await pub.req('/auth/signup', {
      peer: '198.51.100.41',
      body: {
        invite: inv.code,
        email: who.email,
        handle: who.handle,
        display_name: 'Nieuw lid',
        age_confirmed: true,
        terms_version: TERMS_VERSION,
        altcha: await altchaPayload(pub.req),
        locale: 'nl',
      },
    });
    expect(up.status).toBe(403);
    expect(await api.count('SELECT count(*) AS n FROM app_user WHERE email = $1', [who.email])).toBe(0);
  });

  it('a revoked, expired or used-up invite is 409, an unknown one 404, a bad id 400; none writes a row', async () => {
    const revoked = await made();
    expect((await admin.call('DELETE', `/api/admin/invites/${revoked.id}`)).status).toBe(204);
    const old = await made();
    await api.p.owner.query("UPDATE invite SET expires_at = now() - interval '1 second' WHERE id = $1", [old.id]);
    const spent = await made({ uses: 1 });
    await api.p.owner.query('UPDATE invite SET uses = 1, used_at = now() WHERE id = $1', [spent.id]);

    const before = await totalAudit();
    for (const id of [revoked.id, old.id, spent.id]) {
      expect((await admin.call('DELETE', `/api/admin/invites/${id}`)).status, id).toBe(409);
    }
    expect((await admin.call('DELETE', `/api/admin/invites/${randomUUID()}`)).status).toBe(404);
    expect((await admin.call('DELETE', '/api/admin/invites/not-a-uuid')).status).toBe(400);
    expect(await totalAudit()).toBe(before);
  });
});

describe('GET /invites', () => {
  it('lists newest first with the state and the creator, in pages that add up to the table', async () => {
    const mine = await made({ note: 'lijst-test' });
    await api.p.owner.query('UPDATE invite SET uses = max_uses, used_at = now() WHERE id = $1', [mine.id]);
    const cliCreated = await api.p.owner.query<{ id: string }>(
      `INSERT INTO invite (code_hmac, max_uses, expires_at) VALUES (sha256(convert_to(random()::text, 'UTF8')), 1, now() + interval '1 day') RETURNING id`,
    );
    const cliId = (cliCreated.rows[0] as { id: string }).id;

    const expected = (await api.rows<{ id: string }>('SELECT id FROM invite ORDER BY created_at DESC, id DESC')).map(
      (r) => r.id,
    );
    expect(expected.length).toBeGreaterThan(4);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = `limit=3${cursor === null ? '' : `&cursor=${cursor}`}`;
      const r = await admin.call('GET', '/api/admin/invites', undefined, { query: q });
      expect(r.status).toBe(200);
      const page = AdminInviteList.parse(r.body);
      expect(page.items.length).toBeLessThanOrEqual(3);
      seen.push(...page.items.map((i) => i.id));
      cursor = page.next_cursor;
      pages += 1;
    } while (cursor !== null && pages < 100);
    expect(seen).toEqual(expected);

    const all = AdminInviteList.parse(
      (await admin.call('GET', '/api/admin/invites', undefined, { query: 'limit=50' })).body,
    ).items;
    expect(all.find((i) => i.id === mine.id)).toMatchObject({
      note: 'lijst-test',
      state: 'used',
      created_by_handle: admin.handle,
    });
    expect(all.find((i) => i.id === cliId)).toMatchObject({ created_by_handle: null, state: 'open', note: null });
  });

  it('a bad cursor, limit or parameter is 400; a read writes no audit row', async () => {
    const before = await totalAudit();
    for (const query of [
      'cursor=zzz',
      `cursor=${Buffer.from('{"t":"x","i":"y"}').toString('base64url')}`,
      'limit=0',
      'limit=51',
      'x=1',
    ]) {
      expect((await admin.call('GET', '/api/admin/invites', undefined, { query })).status, query).toBe(400);
    }
    await admin.call('GET', '/api/admin/invites');
    expect(await totalAudit()).toBe(before);
  });
});
