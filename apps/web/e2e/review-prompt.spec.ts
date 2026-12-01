import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { expectFits, mailbox, museumPath, spareMuseums, t } from './helpers.ts';

// P3a WP7 (criteria 5 and 9), redrawn in P3g: the member's one-step visit and review screens end to end, in each engine
// with its own seeded reviewer (seed-e2e.ts: `reviewer_<engine>`, one dated visit to R4, no review). "Ik ben hier
// geweest" logs an undated visit by keyboard in one request, the panel answers with a stamp, a date is added, the
// review form opens from the panel, a rating alone saves, it is edited by keyboard, and the cited visit is deleted in
// /paspoort through the two choices. A second test starts from a visited museum (R4). The guard of fixtures.ts covers
// the CSP, the hosts and the console on every page.

const R4 = 'museum-veere-museum-de-schotse-huizen'; // open, no review, visited by the reviewer on 2026-09-12
const NEW_DATE = '2026-10-01';
const AGAIN_DATE = '2026-10-02';
const OTHER_DATE = '2026-09-20';

// The cited visit's delete answers 409, which the browser logs as a failed resource.
test.use({ allowedConsole: [/status of 409/] });

/** Signs the engine's reviewer in by a mailed code (a new code voids the last one: once per test). */
async function signIn(page: Page, request: APIRequestContext, browserName: string): Promise<void> {
  const email = `reviewer-${browserName}@mjk.test`;
  const name = `E2E Reviewer ${browserName}`;
  const handle = `reviewer_${browserName}`;
  const signedInAs = t('account_signed_in_as').replace('{name}', name).replace('{handle}', handle);
  const box = mailbox(request, email);
  await box.reset(); // the other test of this file mailed this address before
  await page.goto('/inloggen');
  const byCode = page.getByRole('region', { name: t('auth_code_heading') });
  await byCode.getByLabel(t('field_email')).fill(email);
  const send = byCode.getByRole('button', { name: t('action_send_code') });
  await expect(send).toBeEnabled({ timeout: 30_000 }); // the ALTCHA proof of work has solved
  await send.click();
  await page.getByLabel(t('field_code')).fill(await box.code());
  await page.getByRole('button', { name: t('action_verify'), exact: true }).click();
  await expect(page.getByText(signedInAs)).toBeVisible();
}

const isVisitPost = (r: { request(): { method(): string }; url(): string }) =>
  r.request().method() === 'POST' && r.url().endsWith('/api/v1/me/visits');

test('log a visit in one tap, add a date, review it with a rating alone, edit by keyboard, delete the cited visit', async ({
  page,
  request,
  browserName,
}) => {
  test.slow(); // an ALTCHA solution, a mailed code and several page loads
  const handle = `reviewer_${browserName}`;
  // A museum no other spec uses (helpers.ts spareMuseums: the fourth by name, unrated, not a photo or curation museum).
  const target = (await spareMuseums(request))[3] as { slug: string; name: string };
  await signIn(page, request, browserName);

  // 1. One tap, by keyboard: exactly one POST with `{museum_id, visited_on: null}`, a 201, and the panel takes the focus.
  await page.goto(museumPath('nl', target.slug));
  const one = page.getByRole('button', { name: t('marks_visit_one') });
  await expect(one).toBeVisible(); // the marks have arrived
  await one.focus();
  const posted = page.waitForResponse(isVisitPost);
  await page.keyboard.press('Enter');
  const answer = await posted;
  expect(answer.status()).toBe(201);
  const body = answer.request().postDataJSON() as Record<string, unknown>;
  expect(Object.keys(body).sort(), 'no note key, nothing else').toEqual(['museum_id', 'visited_on']);
  expect(body.visited_on).toBeNull();
  expect(body.museum_id).toMatch(/^[0-9a-f-]{36}$/);
  const panel = page.locator('.visit-panel');
  const status = panel.getByRole('status');
  await expect(status).toHaveText(t('marks_visit_saved'));
  await expect(status).toBeFocused();
  await expect(panel.locator('.visit-stamp')).toBeVisible();
  await expect(panel.locator('.visit-panel__stamp p')).toContainText(t('stamp_undated'));

  // 2. A date afterwards: the form, one PATCH, and the stamp and the text show the date.
  await panel.getByRole('button', { name: t('marks_visit_change') }).click();
  await panel.getByLabel(t('marks_visit_date')).fill(NEW_DATE);
  const patched = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && /\/api\/v1\/me\/visits\/[0-9a-f-]{36}$/.test(r.url()),
  );
  await panel.getByRole('button', { name: t('action_save'), exact: true }).click();
  expect((await patched).status()).toBe(200);
  await expect(panel.locator('.visit-panel__stamp p')).toContainText('1 oktober 2026');
  await expect(panel.locator('.visit-form')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: t('marks_visit_change') })).toBeFocused();

  // 3. "Geef een beoordeling": the form opens with its heading focused and that visit chosen.
  await panel.getByRole('button', { name: t('marks_visit_review') }).click();
  const form = page.locator('form.review-form');
  await expect(form).toBeVisible();
  await expect(form.getByRole('heading', { level: 3 })).toBeFocused();
  await expect(form.getByLabel(t('review_form_visit'))).toHaveValue(/.+/);
  await expect(form.locator('select option:checked')).toHaveText('1 oktober 2026');
  await expect(form.getByText(t('review_form_public_date').replace('{date}', '1 oktober 2026'))).toBeVisible();
  // The open form, its aspects shown too, at a phone's and a laptop's width: nothing sideways, every target 44 px.
  await form.locator('details.review-aspects-more > summary').click();
  await expectFits(page, 'form.review-form', 'the review form');

  // The rating alone saves (no aspect, no text).
  const group = (legend: string) => form.getByRole('group', { name: legend });
  await group(t('review_form_rating')).getByLabel(t('review_form_stars').replace('{n}', '4')).check();
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/reviews'));
  await form.getByRole('button', { name: t('review_form_submit'), exact: true }).click();
  expect((await created).status()).toBe(201);
  // The form closes after the answer: until then its own "4 van 5" labels would match too (WebKit, a race).
  await expect(form).toHaveCount(0);
  const mine = page.getByRole('region', { name: t('review_mine_h') });
  await expect(mine.getByText(t('review_form_stars').replace('{n}', '4'))).toBeVisible();
  await expect(mine.getByText(t('review_mine_edited'))).toHaveCount(0);
  await expect(panel.getByRole('button', { name: t('marks_visit_review') })).toHaveCount(0); // it has a review now
  const list = await request.get(`/api/v1/museums/${target.slug}/reviews`);
  expect(list.ok()).toBe(true);
  expect(
    ((await list.json()) as { items: { author: { handle: string } }[] }).items.map((r) => r.author.handle),
  ).toContain(handle);

  // 4. Edit by keyboard: Tab into the rating group, arrow keys and Space work on the native radios, and the closed
  // "more aspects" details opens with Enter on its summary.
  await mine.getByRole('button', { name: t('passport_edit') }).click();
  const rating = group(t('review_form_rating'));
  await rating.getByLabel(t('review_form_stars').replace('{n}', '4')).focus();
  await page.keyboard.press('ArrowRight');
  await expect(rating.getByLabel(t('review_form_stars').replace('{n}', '5'))).toBeChecked();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(rating.getByLabel(t('review_form_stars').replace('{n}', '3'))).toBeChecked();
  const aspects = form.locator('details.review-aspects-more');
  await expect(aspects).not.toHaveAttribute('open', '');
  await aspects.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(aspects).toHaveAttribute('open', '');
  const kid = group(t('review_form_aspect_kid_friendly'));
  await kid.getByLabel(t('review_form_stars').replace('{n}', '2')).focus();
  await page.keyboard.press('Space');
  await expect(kid.getByLabel(t('review_form_stars').replace('{n}', '2'))).toBeChecked();
  await form.getByLabel(t('review_form_body')).fill('Rustig en mooi.');
  const edited = page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/api\/v1\/reviews\//.test(r.url()));
  await form.getByRole('button', { name: t('review_form_submit'), exact: true }).click();
  expect((await edited).status()).toBe(200);
  await expect(form).toHaveCount(0);
  await expect(mine.getByText(t('review_mine_edited'))).toBeVisible();
  await expect(mine.getByText('Rustig en mooi.')).toBeVisible();

  // A second, dated visit (the panel closes first), so the passport can offer to move the review to it.
  await panel.getByRole('button', { name: t('marks_visit_not_now') }).click();
  const actions = page.locator('.visit-actions');
  await actions.getByRole('button', { name: t('marks_visit_again') }).click();
  await actions.getByLabel(t('marks_visit_date')).fill(OTHER_DATE);
  const second = page.waitForResponse(isVisitPost);
  await actions.getByRole('button', { name: t('marks_visit_submit'), exact: true }).click();
  expect((await second).status()).toBe(201);
  await expect(panel.getByRole('status')).toHaveText(t('marks_visit_saved'));
  await expect(panel.getByRole('button', { name: t('marks_visit_review') })).toHaveCount(0); // it has a review

  // 5. /paspoort: the visit the review cites cannot go; the two choices; deleting the review lets the visit go.
  await page
    .getByRole('banner')
    .getByRole('link', { name: t('page_passport') })
    .click();
  await expect(page).toHaveURL(/\/paspoort$/);
  const visits = page.getByRole('region', { name: t('passport_h_visits') });
  const row = visits.getByRole('listitem').filter({ hasText: '1 oktober 2026' });
  await row.getByRole('button', { name: t('passport_delete'), exact: true }).click();
  await row.getByRole('button', { name: t('passport_delete_sure') }).click();
  const choices = row.getByRole('group', { name: t('review_cited_h') });
  await expect(choices).toBeVisible();
  await expect(choices.getByRole('button', { name: t('review_cited_move') })).toBeVisible();
  await choices.getByRole('button', { name: t('review_cited_delete') }).click();
  await expect(row).toHaveCount(0);
  const other = visits.getByRole('listitem').filter({ hasText: '20 september 2026' });
  await other.getByRole('button', { name: t('passport_delete'), exact: true }).click();
  await other.getByRole('button', { name: t('passport_delete_sure') }).click();
  await expect(other).toHaveCount(0);
  const after = await request.get(`/api/v1/museums/${target.slug}/reviews`);
  const authors = ((await after.json()) as { items: { author: { handle: string } }[] }).items.map(
    (r) => r.author.handle,
  );
  expect(authors).not.toContain(handle); // the other engine's reviewer may have a review here at the same time
});

test('a visited museum: "Bezocht", the passport link, "Nog een bezoek" with a date, and "Niet nu" brings "Beoordeel" back', async ({
  page,
  request,
  browserName,
}) => {
  test.slow();
  await signIn(page, request, browserName);

  await page.goto(museumPath('nl', R4));
  const name = (await page.getByRole('heading', { level: 1 }).textContent()) ?? '';
  const actions = page.locator('.visit-actions');
  await expect(actions.getByText(t('marks_visited'), { exact: true })).toBeVisible();
  await expect(actions.getByRole('link', { name: t('welcome_to_passport') })).toHaveAttribute('href', /\/paspoort$/);
  await expect(actions.getByRole('button', { name: t('marks_visit_one') })).toHaveCount(0);

  // "Nog een bezoek" opens the date-and-note form (no request yet); it fits at both widths.
  await actions.getByRole('button', { name: t('marks_visit_again') }).click();
  const date = actions.getByLabel(t('marks_visit_date'));
  await expect(date).toBeVisible();
  await expectFits(page, '.visit-actions', 'the date-and-note form');
  await date.fill(AGAIN_DATE);
  const posted = page.waitForResponse(isVisitPost);
  await actions.getByRole('button', { name: t('marks_visit_submit'), exact: true }).click();
  const answer = await posted;
  expect(answer.status()).toBe(201);
  expect((answer.request().postDataJSON() as { visited_on: string }).visited_on).toBe(AGAIN_DATE);

  // The panel answers with the dated stamp, and it fits too.
  const panel = page.locator('.visit-panel');
  await expect(panel.getByRole('status')).toHaveText(t('marks_visit_saved'));
  await expect(panel.getByRole('status')).toBeFocused();
  await expect(panel.locator('.visit-panel__stamp p')).toContainText('2 oktober 2026');
  await expectFits(page, '.visit-actions', 'the visit panel');

  // While the panel is open the slot's own "Beoordeel" button waits; "Niet nu" closes it and gives it back.
  const prompt = page.getByRole('button', { name: t('review_mine_prompt').replace('{name}', name) });
  await expect(prompt).toHaveCount(0);
  await panel.getByRole('button', { name: t('marks_visit_not_now') }).click();
  await expect(panel).toHaveCount(0);
  await expect(prompt).toBeVisible();
  await expect(actions.getByRole('button', { name: t('marks_visit_again') })).toBeFocused();
});
