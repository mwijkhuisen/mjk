import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { mailbox, t } from './helpers.ts';

// P3c WP1.8: the notice and appeal pages end to end, in each engine. A reader (no account) opens a seeded public
// review, follows its report link, fills the form with its own address and a unique explanation, solves ALTCHA and
// sees the reference; the confirmation mail holds that reference and the review's link but never the explanation.
// The guard of fixtures.ts covers the CSP, the hosts and the console on every page.

const R3 = 'fort-bij-vijfhuizen'; // one review by seed_reviewer_4
const R3_TEXT = 'Leuk voor een middag.';

const reviewIdOf = async (request: APIRequestContext): Promise<string> => {
  const list = (await (await request.get(`/api/v1/museums/${R3}/reviews`)).json()) as {
    items: { id: string; body: string | null }[];
  };
  const found = list.items.find((r) => r.body === R3_TEXT);
  if (found === undefined) throw new Error('the seeded review of R3 is missing');
  return found.id;
};

test('a reader reports a review: the reference on screen, the mail holds it and the review link, not the explanation', async ({
  page,
  request,
  browserName,
}) => {
  test.slow(); // an ALTCHA solution and a mailed confirmation
  const id = await reviewIdOf(request);
  const email = `reporter-${browserName}@mjk.test`;
  const explanation = `E2E melding ${browserName} ${Date.now()} ${Math.random().toString(36).slice(2)}`;

  await page.goto(`/reviews/${id}`);
  await page.getByRole('link', { name: t('report_link_review') }).click();
  await expect(page).toHaveURL(new RegExp(`/melden\\?item=review(%3A|:)${id}$`));
  await expect(page.getByRole('heading', { level: 1, name: t('report_h') })).toBeVisible();

  await page.getByLabel(t('report_category')).selectOption('copyright');
  await page.getByLabel(t('report_explanation')).fill(explanation);
  await page.getByLabel(t('report_name'), { exact: true }).fill(`E2E Reporter ${browserName}`);
  await page.getByLabel(t('report_email'), { exact: true }).fill(email);
  await page.getByLabel(t('report_good_faith')).check();
  const submit = page.getByRole('button', { name: t('report_submit') });
  await expect(submit).toBeEnabled({ timeout: 30_000 }); // the ALTCHA proof of work has solved
  await submit.click();

  const done = page.getByRole('region', { name: t('report_sent_h') });
  await expect(done).toBeVisible();
  const reference = (await done.locator('code').textContent()) ?? '';
  expect(reference).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  await expect(done.getByText(t('report_sent_mail'))).toBeVisible();

  const text = await mailbox(request, email).text();
  expect(text).toContain(reference);
  expect(text).toContain(`/reviews/${id}`);
  expect(text).not.toContain(explanation);
});

test('the report link on a profile opens the form for that profile', async ({ page }) => {
  await page.goto('/u/seed_reviewer_4');
  await page.getByRole('link', { name: t('report_link_profile') }).click();
  await expect(page).toHaveURL(/\/melden\?item=profile(%3A|:)seed_reviewer_4$/);
  await expect(page.getByRole('heading', { level: 1, name: t('report_h') })).toBeVisible();
  await expect(page.getByLabel(t('report_explanation'))).toBeVisible();
});

test('an appeal link with a malformed reference shows no form, and the fragment leaves the address bar', async ({
  page,
}) => {
  await page.goto(`/bezwaar#${'!'.repeat(67)}`);
  await expect(page.getByText(t('appeal_no_reference'))).toBeVisible();
  await expect(page.locator('form')).toHaveCount(0);
  expect(page.url()).not.toContain('#');
});

// The server answers 422 for a reference it does not know, which the browser logs as a failed resource.
test.describe('an unknown reference', () => {
  test.use({ allowedConsole: [/status of 422/] });

  test('a well-formed but unknown reference is refused with the not-valid message', async ({ page }) => {
    await page.goto(`/bezwaar#${'A'.repeat(67)}`);
    await page.getByLabel(t('appeal_explanation')).fill('E2E bezwaar');
    expect(page.url()).not.toContain('#'); // read and removed after hydration, before the form shows
    await page.getByRole('button', { name: t('appeal_submit') }).click();
    await expect(page.getByText(t('appeal_err_invalid'))).toBeVisible();
  });
});
