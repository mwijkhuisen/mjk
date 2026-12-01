import { sql } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';

// P3c PR 3 (db/migrations/20261203000001_curation.sql): a member's report keeps its note on the museum_change row,
// 1 to 500 code points under P3a's text rule (line breaks allowed), and only a report has one. mjk_api writes it
// (its table-level INSERT); mjk_worker, the sync, never can.

let p: PassportDb;
let museumId: string;
let reporterId: string;
beforeAll(async () => {
  p = await openPassportDb();
  museumId = (await p.visible(0)).id;
  reporterId = (await p.newMember()).id;
}, 120_000);
afterAll(() => p?.close());

const code = (q: Promise<unknown>) =>
  q.then(
    () => 'ok',
    (e: { code?: string }) => e.code ?? 'error',
  );

let field = 0;
const FIELDS = ['website', 'photo_policy', 'admission_adult_cents', 'museumkaart_status', 'temp_closed', 'closed_on'];
/** One pending report as mjk_api, with its note; each on its own field, so the pending index never collides. */
const report = (note: string | null, origin = 'report') =>
  code(
    sql`INSERT INTO museum_change (museum_id, field, old, new, origin, state, reporter_id, note)
        VALUES (${museumId}::uuid, ${FIELDS[field++ % FIELDS.length]}, 'null'::jsonb, '"x"'::jsonb, ${origin}, 'pending',
                ${reporterId}::uuid, ${note})`.execute(p.db),
  );
const clear = () => p.owner.query(`DELETE FROM museum_change WHERE museum_id = $1`, [museumId]);

it('takes a note of 1 to 500 code points on a report, line breaks included', async () => {
  await clear();
  expect(await report('De prijs is nu € 15,50.\nZie hun website.')).toBe('ok');
  expect(await report('x'.repeat(500))).toBe('ok');
  expect(await report(null)).toBe('ok');
  await clear();
});

it('refuses an empty, a too long, a control and a bidi character note', async () => {
  await clear();
  expect(await report('')).toBe('23514');
  expect(await report('x'.repeat(501))).toBe('23514');
  expect(await report('a\u{0007}b')).toBe('23514');
  expect(await report('a\u{202E}b')).toBe('23514');
  await clear();
});

it('refuses a note on anything but a report', async () => {
  await clear();
  expect(await report('een notitie', 'admin')).toBe('23514');
  expect(await report(null, 'admin')).toBe('ok');
  await clear();
});

it('the worker cannot write a note', async () => {
  expect(
    await code(
      sql`INSERT INTO museum_change (museum_id, field, old, new, note) VALUES (${museumId}::uuid, 'website', 'null'::jsonb,
          '"x"'::jsonb, 'x')`.execute(p.worker),
    ),
  ).toBe('42501');
});
