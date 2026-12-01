import { AdminAuditList } from '@mjk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeAuthz } from './authz-table.ts';
import { type AdminApi, openAdminApi, type Staff, useAccessCerts } from './harness.ts';

// P3c WP2.4: GET /audit (A§8, A§14), admins only: newest first by id, `before` exclusive, the actor's handle by a
// left join (null for the system and for a member who is gone), the bigint ids as strings, and no row for a read.
// (audit.int.test.ts is PR 1's: one audit row per moderation request.)

let api: AdminApi;
let admin: Staff;
useAccessCerts();
beforeAll(async () => {
  api = await openAdminApi();
  admin = await api.staff('admin');
  // Rows to page through: the system's, and one of the admin's own.
  for (let i = 0; i < 12; i += 1) {
    await api.p.owner.query(
      `INSERT INTO audit_log (actor_id, actor_kind, action, target_kind, target_id, detail)
       VALUES ($1, $2, 'test.entry', 'thing', gen_random_uuid(), $3::jsonb)`,
      [
        i % 3 === 0 ? admin.id : null,
        i % 3 === 0 ? 'admin' : 'system',
        JSON.stringify({ n: i, ok: true, s: 'x', z: null }),
      ],
    );
  }
}, 180_000);
afterAll(() => api?.close());

describeAuthz(() => api, [{ name: 'audit log', method: 'GET', path: '/api/admin/audit', staff: 200, adminOnly: true }]);

const get = (query: string) => admin.call('GET', '/api/admin/audit', undefined, { query });
const total = () => api.count('SELECT count(*) AS n FROM audit_log');

describe('GET /audit', () => {
  it('lists newest first by id with the actor’s handle, the target and the detail as written', async () => {
    const r = await get('limit=12');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    const page = AdminAuditList.parse(r.body);
    expect(page.items).toHaveLength(12);
    const ids = page.items.map((i) => BigInt(i.id));
    expect(ids).toEqual([...ids].sort((a, b) => (a < b ? 1 : -1)));
    const top = page.items[0];
    expect(top).toMatchObject({ action: 'test.entry', target_kind: 'thing', actor_kind: 'system' });
    expect(top?.actor_handle).toBeNull();
    expect(top?.detail).toEqual({ n: 11, ok: true, s: 'x', z: null });
    const own = page.items.find((i) => i.detail.n === 9);
    expect(own).toMatchObject({ actor_kind: 'admin', actor_handle: admin.handle });
    expect(new Date(own?.at ?? '').getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('pages with `before` (exclusive) and the pages add up to the table without a repeat', async () => {
    const expected = (
      await api.rows<{ id: string }>('SELECT id::text AS id FROM audit_log ORDER BY audit_log.id DESC')
    ).map((r) => r.id);
    expect(expected.length).toBeGreaterThan(7);
    const seen: string[] = [];
    let before: string | null = null;
    let pages = 0;
    do {
      const r = await get(`limit=7${before === null ? '' : `&before=${before}`}`);
      expect(r.status).toBe(200);
      const page = AdminAuditList.parse(r.body);
      seen.push(...page.items.map((i) => i.id));
      before = page.next_before;
      pages += 1;
      if (before !== null) expect(page.items.at(-1)?.id).toBe(before);
    } while (before !== null && pages < 200);
    expect(seen).toEqual(expected);
    // The oldest id as `before` is an empty page, and a `before` above every id is the first page.
    const oldest = expected.at(-1) as string;
    expect(AdminAuditList.parse((await get(`before=${oldest}`)).body)).toEqual({ items: [], next_before: null });
    const top = AdminAuditList.parse((await get('before=9223372036854775807&limit=1')).body);
    expect(top.items.map((i) => i.id)).toEqual([expected[0]]);
  });

  it('a bad `before`, limit or parameter is 400', async () => {
    for (const query of [
      'before=0',
      'before=-1',
      'before=abc',
      'before=1.5',
      'before=9223372036854775808',
      'before=1&before=2',
      'limit=0',
      'limit=51',
      'x=1',
    ]) {
      expect((await get(query)).status, query).toBe(400);
    }
  });

  it('a read writes no audit row', async () => {
    const before = await total();
    await get('limit=5');
    await admin.call('GET', '/api/admin/audit');
    expect(await total()).toBe(before);
  });
});
