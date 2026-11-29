import { afterAll, beforeAll, expect, it } from 'vitest';
import { signReference } from '../../src/moderation/reference.ts';
import { accountsApp, altchaPayload } from '../auth/app.ts';
import { openPassportDb, type PassportDb } from '../passport/fixtures.ts';
import { memberWithReview } from '../reviews/fixtures.ts';

// P3c WP1.5 (invariant 8): the api's log lines through a report, an appeal and the refused ones (a 404, a 422, a 429,
// a bad ALTCHA, a forged reference) hold fixed codes only: no email, name, explanation, reference, ALTCHA payload,
// handle, id or IP address.

let p: PassportDb;
let t: ReturnType<typeof accountsApp>;

beforeAll(async () => {
  p = await openPassportDb();
  t = accountsApp(p);
}, 180_000);
afterAll(() => p?.close());

it('logs no personal data for a report, an appeal and the refused ones', async () => {
  const museumId = (await p.visible(7)).id;
  const m = await memberWithReview(p, museumId);
  const act = (
    await p.admin.query<{ id: string }>(
      `INSERT INTO moderation_action (target_kind, target_id, affected_user_id, type, ground_kind, ground_ref, facts)
       VALUES ('review', $1, $2, 'remove', 'terms', 'spam', 'Geheime feiten.') RETURNING id`,
      [m.reviewId, m.userId],
    )
  ).rows[0]?.id as string;
  const secrets = {
    email: 'logcheck.notifier@example.org',
    name: 'Logcheck Notifier',
    explanation: 'Uitleg die nergens in een log mag staan.',
    ip: '203.0.113.77',
  };
  const altcha = await altchaPayload(t.req);
  const reference = signReference(t.keys, 'action', act);
  const report = (over: Record<string, unknown>, peer: string, alt = altcha) =>
    t.req('/reports', {
      peer,
      body: {
        target_kind: 'review',
        target_id: m.reviewId,
        category: 'privacy',
        explanation: secrets.explanation,
        name: secrets.name,
        email: secrets.email,
        good_faith: true,
        altcha: alt,
        locale: 'nl',
        ...over,
      },
    });
  const statuses = [
    (await report({}, secrets.ip)).status, // 202
    (await report({}, secrets.ip)).status, // 400: the solution is spent
    (await report({ target_id: '0198f0a0-0000-7000-8000-000000000001' }, secrets.ip, await altchaPayload(t.req)))
      .status, // 404
    (await report({ extra: 1 }, secrets.ip)).status, // 422
    (
      await t.req('/appeals', {
        peer: secrets.ip,
        body: { reference, explanation: secrets.explanation, locale: 'nl' },
      })
    ).status, // 202
    (
      await t.req('/appeals', {
        peer: secrets.ip,
        body: { reference, explanation: secrets.explanation, locale: 'nl' },
      })
    ).status, // 409
    (
      await t.req('/appeals', {
        peer: secrets.ip,
        body: { reference: 'A'.repeat(67), explanation: secrets.explanation, locale: 'nl' },
      })
    ).status, // 422
  ];
  // Drive the same /24 into the limiter so a refused (429) line is logged too.
  for (let i = 0; i < 12; i++)
    statuses.push(
      (
        await t.req('/appeals', {
          peer: `203.0.113.${100 + i}`,
          body: { reference: 'A'.repeat(67), explanation: secrets.explanation, locale: 'nl' },
        })
      ).status,
    );
  expect(statuses.slice(0, 7)).toEqual([202, 400, 404, 422, 202, 409, 422]);
  expect(statuses).toContain(429);

  const lines = t.lines();
  expect(lines.length).toBeGreaterThan(0);
  const text = JSON.stringify(lines);
  for (const [what, value] of Object.entries({
    ...secrets,
    reference,
    altcha,
    handle: m.handle,
    reviewId: m.reviewId,
    actionId: act,
    userId: m.userId,
    facts: 'Geheime feiten',
    prefix: '203.0.113',
  }))
    expect(text, what).not.toContain(value);
  // Every message is a fixed code.
  for (const l of lines) expect(String(l.msg), JSON.stringify(l)).toMatch(/^[a-z_]{1,40}$/);
});
