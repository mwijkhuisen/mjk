import type { APIRequestContext, Locator } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import {
  ADMIN_URL,
  adminHeaderFindings,
  adminSignedIn,
  MEDIA_URL,
  museumPath,
  openReviewForm,
  owner,
  PUBLIC_URL,
  publicContext,
  signUpMember,
  t,
  testPhoto,
  watchPublic,
  watchResponses,
} from './helpers.ts';

// P3c WP2.6 (E6): the admin screens end to end, Chromium as the admin (owner_chromium) and WebKit as the moderator
// (owner_webkit). Each flow makes its own members through the invite (never a seeded one: a seeded member's address
// is read by another spec, which would then find this spec's stale code) and its own items, so the engines and the
// other specs never touch each other's data:
//   - photos: a new member's two photos wait for review on `scheepvaartmuseum-bergen-op-zoom`; the admin host's
//     queue shows them, the preview loads, one is approved (public on media.<domain> within 60 s) and one rejected
//     with a ground and facts (never public);
//   - a notice from the report form is opened and decided `no_action`;
//   - the member screen: a lookup, no role control for the moderator and a 403 for a role change she sends anyway;
//   - @posting (Chromium only, ITS OWN PASS: the pause stops every sign-up, review and photo on the site, so no other
//     spec may run beside it): posting paused, the review form says so, posting reopened, the form works again.
// The @photos tests share the admin sign-in with admin-headers.spec.ts (helpers.ts adminSignedIn). The guard of
// fixtures.ts covers the admin pages (CSP, hosts, console); the members' pages are on their own context, and each
// gets the same checks through helpers.ts `watchPublic`, asserted at the end of the test.

const FORBIDDEN = 'scheepvaartmuseum-bergen-op-zoom'; // photo_policy forbidden: the form warns and still allows
const R3 = 'fort-bij-vijfhuizen'; // one review by seed_reviewer_4
const R3_TEXT = 'Leuk voor een middag.';

// The signed-out SPA's 401 when adminSignedIn signs in itself: the browser logs it as a failed resource. Any other
// status is the test's own (the member screen's 403 below).
test.use({ baseURL: ADMIN_URL, allowedConsole: [/status of 401\b/] });

type ApiReview = {
  id: string;
  body: string | null;
  author: { handle: string };
  photos: { id: string; public_key: string; widths: number[] }[];
};
const reviewsOf = async (request: APIRequestContext, slug: string): Promise<ApiReview[]> =>
  (
    (await (await request.get(`${PUBLIC_URL}/api/v1/museums/${slug}/reviews?limit=50`)).json()) as {
      items: ApiReview[];
    }
  ).items;

const stars = (n: number) => t('review_form_stars').replace('{n}', String(n));

const tickConsents = async (form: Locator) => {
  await form.getByLabel(t('photo_consent_own')).check();
  await form.getByLabel(t('photo_consent_people')).check();
  await form.getByLabel(t('photo_consent_artwork')).check();
  const file = form.getByLabel(t('photo_file'));
  await expect(file).toBeEnabled();
  return file;
};

test('@photos a new member`s pending photos: one approved and public, one rejected and never public', async ({
  page,
  request,
  browser,
  browserName,
}) => {
  test.setTimeout(300_000); // a sign-up, two photos through the media role, a sign-in and a publish
  const stamp = Date.now().toString(36);
  const handle = `mod_ph_${browserName}_${stamp}`;
  const approveAlt = `E2E goedkeuren ${browserName} ${stamp}`;
  const rejectAlt = `E2E afwijzen ${browserName} ${stamp}`;
  const facts = `E2E feiten ${browserName} ${stamp}`;
  const seed = browserName === 'chromium' ? 1 : 3; // a picture of its own per photo and per engine

  // 1. The member: signs up, logs a visit, uploads two photos with their own descriptions and saves the review.
  const memberContext = await publicContext(browser);
  try {
    const member = await memberContext.newPage();
    const memberWatch = await watchPublic(member, browserName);
    await signUpMember(member, request, handle);
    const form = await openReviewForm(member, FORBIDDEN);
    const file = await tickConsents(form);
    const photos = [
      { alt: approveAlt, seed },
      { alt: rejectAlt, seed: seed + 1 },
    ];
    for (const [i, p] of photos.entries()) {
      await file.setInputFiles({ name: `zaal-${i}.png`, mimeType: 'image/png', buffer: testPhoto(p.seed) });
      const item = form.locator('.photo-list li').nth(i);
      await expect(item.getByText(t('photo_pending'))).toBeVisible({ timeout: 60_000 });
      await item.getByLabel(t('photo_alt_label')).fill(p.alt);
      await item.getByRole('button', { name: t('photo_alt_save') }).click();
      await expect(item.getByText(t('photo_alt_saved'))).toBeVisible();
    }
    await form
      .getByRole('group', { name: t('review_form_rating') })
      .getByLabel(stars(3))
      .check();
    const created = member.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/reviews'),
    );
    await form.getByRole('button', { name: t('review_form_submit'), exact: true }).click();
    expect((await created).status()).toBe(201);
    await expect(form).toHaveCount(0);

    // 2. The admin host: the summary counts a waiting photo, the photo screen shows both, with their previews.
    const responses = watchResponses(page, new URL(ADMIN_URL).host);
    await adminSignedIn(page, request, browserName);
    const waiting = new RegExp(t('admin_queue_count').replace('{n}', '[1-9]\\d*'));
    const photosRow = page
      .getByRole('main')
      .locator('li')
      .filter({ hasText: t('admin_nav_photos') });
    await expect(async () => {
      await page.goto('/');
      await expect(photosRow).toContainText(waiting, { timeout: 5_000 });
    }).toPass({ timeout: 90_000 });

    await page
      .getByRole('navigation', { name: t('admin_nav_label') })
      .getByRole('link', { name: t('admin_nav_photos'), exact: true })
      .click();
    await expect(page.getByRole('heading', { name: t('admin_nav_photos'), level: 1 })).toBeVisible();
    const card = (alt: string) =>
      page.locator('main article').filter({ has: page.getByRole('img', { name: alt, exact: true }) });
    const idOfPreview = async (c: Locator): Promise<string> => {
      const img = c.getByRole('img');
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
      const src = (await img.getAttribute('src')) ?? '';
      const id = /^\/api\/admin\/media\/([0-9a-f-]{36})\/preview\?w=1200$/.exec(src)?.[1];
      expect(id, `the preview's address: ${src}`).toBeDefined();
      return id as string;
    };
    await expect(card(approveAlt)).toBeVisible({ timeout: 30_000 });
    await expect(card(approveAlt)).toContainText(handle);
    const approvedId = await idOfPreview(card(approveAlt));
    const rejectedId = await idOfPreview(card(rejectAlt));
    expect(rejectedId).not.toBe(approvedId);

    // 3. Reject the second with a ground and facts on the same screen; the first is approved.
    const rejecting = card(rejectAlt);
    await rejecting.getByRole('button', { name: t('admin_reject'), exact: true }).click();
    await rejecting.getByLabel(t('admin_facts')).fill(facts);
    await rejecting.getByRole('button', { name: t('admin_do_action'), exact: true }).click();
    await expect(rejecting.getByRole('status')).toContainText(t('admin_photo_rejected'));
    await card(approveAlt)
      .getByRole('button', { name: t('admin_approve'), exact: true })
      .click();
    await expect(card(approveAlt).getByRole('status')).toContainText(t('admin_photo_approved'));

    // 4. Within 60 s the approved photo is public and loads from the media origin; the rejected one never is.
    const mine = async () => (await reviewsOf(request, FORBIDDEN)).find((r) => r.author.handle === handle);
    await expect.poll(async () => (await mine())?.photos.map((p) => p.id), { timeout: 60_000 }).toEqual([approvedId]);
    const key = (await mine())?.photos[0]?.public_key ?? '';
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    await member.goto(`${museumPath('nl', FORBIDDEN)}/reviews`);
    const img = member
      .locator('.review-card')
      .filter({ hasText: `E2E ${handle}` })
      .locator('picture img');
    await img.scrollIntoViewIfNeeded();
    await expect(img).toHaveAttribute('src', new RegExp(`^${MEDIA_URL}/p/${key}/\\d+\\.webp$`));
    await expect(img).toHaveAttribute('alt', approveAlt);
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
    expect((await mine())?.photos.map((p) => p.id)).not.toContain(rejectedId);

    // 5. The previews carried the admin headers and their own sandbox CSP.
    const seen = await responses.all();
    expect(seen.some((r) => r.url.pathname === `/api/admin/media/${approvedId}/preview`)).toBe(true);
    expect(adminHeaderFindings(seen)).toEqual([]);
    memberWatch.check();
  } finally {
    await memberContext.close();
  }
});

test('@photos a notice from the report form is opened and decided with no action', async ({
  page,
  request,
  browser,
  browserName,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now().toString(36);
  const explanation = `E2E melding ${browserName} ${stamp}`;
  const email = `notifier-${browserName}-${stamp}@mjk.test`;
  const category = browserName === 'chromium' ? 'portrait' : 'privacy'; // not report.spec's: easy to tell apart

  // 1. A reader reports the seeded review through the form (ALTCHA solved in the page), as report.spec.ts does.
  const reviews = await reviewsOf(request, R3);
  const reviewId = reviews.find((r) => r.body === R3_TEXT)?.id;
  expect(reviewId, 'the seeded review of R3').toBeDefined();
  const readerContext = await publicContext(browser);
  let reference = '';
  try {
    const reader = await readerContext.newPage();
    const readerWatch = await watchPublic(reader, browserName);
    await reader.goto(`/reviews/${reviewId}`);
    await reader.getByRole('link', { name: t('report_link_review') }).click();
    await reader.getByLabel(t('report_category')).selectOption(category);
    await reader.getByLabel(t('report_explanation')).fill(explanation);
    await reader.getByLabel(t('report_name'), { exact: true }).fill(`E2E Melder ${browserName}`);
    await reader.getByLabel(t('report_email'), { exact: true }).fill(email);
    await reader.getByLabel(t('report_good_faith')).check();
    const submit = reader.getByRole('button', { name: t('report_submit') });
    await expect(submit).toBeEnabled({ timeout: 30_000 }); // the ALTCHA proof of work has solved
    await submit.click();
    const done = reader.getByRole('region', { name: t('report_sent_h') });
    await expect(done).toBeVisible();
    reference = (await done.locator('code').textContent()) ?? '';
    expect(reference).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    readerWatch.check();
  } finally {
    await readerContext.close();
  }

  // 2. The admin host: the open list links the notice (its reference is the notice's id), the notice shows the
  // explanation and the review as reported, and a decision of no action closes it.
  await adminSignedIn(page, request, browserName);
  await page.goto('/meldingen');
  const link = page.locator(`main a[href="/meldingen/${reference}"]`);
  await expect(link).toBeVisible({ timeout: 30_000 });
  await link.click();
  await expect(page.getByRole('heading', { level: 1, name: t('admin_h_notice') })).toBeVisible();
  await expect(page.getByText(explanation, { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: t('admin_target_review') })).toBeVisible();
  await expect(page.getByText(R3_TEXT).first()).toBeVisible();
  await page.getByRole('button', { name: t('admin_decide_submit'), exact: true }).click();
  await expect(page.getByRole('status')).toContainText(t('admin_decision_none'));

  // 3. It is on the decided list now.
  await page
    .getByRole('main')
    .getByRole('link', { name: t('admin_nav_notices'), exact: true })
    .click();
  await page.getByRole('button', { name: t('admin_state_decided'), exact: true }).click();
  // `has` is relative to each row, so its locator names the link inside the row (not from `main`).
  const row = page.locator('main li').filter({ has: page.locator(`a[href="/meldingen/${reference}"]`) });
  await expect(row).toContainText(t('admin_decision_none'));
});

test.describe('the member screen', () => {
  // The moderator's refused role change (403) is logged as a failed resource too; one pattern (CLAUDE.md).
  test.use({ allowedConsole: [/status of 40[13]\b/] });

  test('@photos the member screen: a lookup by handle, the role control only for an admin, a role change refused for a moderator', async ({
    page,
    request,
    browserName,
  }) => {
    test.setTimeout(120_000);
    const isAdmin = browserName === 'chromium';
    await adminSignedIn(page, request, browserName);
    await page.goto('/leden');
    await page.getByLabel(t('admin_member_q')).fill('seed_reviewer_4');
    await page.getByRole('button', { name: t('action_search'), exact: true }).click();
    await page.locator('main li').filter({ hasText: '(seed_reviewer_4)' }).getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1, name: t('admin_h_member') })).toBeVisible();
    await expect(page.getByRole('main').getByText('(seed_reviewer_4)')).toBeVisible();
    // Trust is for every staff member; the role only for an admin.
    await expect(
      page.getByRole('button', { name: new RegExp(`^(${t('admin_trust_on')}|${t('admin_trust_off')})$`) }),
    ).toBeVisible();
    const role = page.getByRole('combobox', { name: t('admin_role'), exact: true });
    if (isAdmin) await expect(role).toBeVisible();
    else {
      await expect(role).toHaveCount(0);
      await expect(page.getByRole('heading', { level: 2, name: t('admin_role'), exact: true })).toHaveCount(0);
      // Sent anyway from the page's own fetch (its cookie and Access header): refused.
      const id = new URL(page.url()).pathname.split('/').pop();
      const status = await page.evaluate(
        async (userId) =>
          (
            await fetch(`/api/admin/users/${userId}`, {
              method: 'PATCH',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ role: 'admin' }),
            })
          ).status,
        id,
      );
      expect(status).toBe(403);
    }
  });
});

// The pause is the whole site's: no other spec may run while it holds, so stack.sh runs this describe alone.
test.describe('@posting', () => {
  test.afterEach(async ({ page, browserName }) => {
    if (browserName !== 'chromium') return;
    // Posting is left open whatever happened (a second PUT of the same state changes nothing).
    await page
      .context()
      .request.put(`${ADMIN_URL}/api/admin/posting`, {
        headers: { 'cf-access-jwt-assertion': owner(browserName).jwt, origin: ADMIN_URL },
        data: { state: 'open' },
      })
      .catch(() => undefined);
  });

  test('@posting the admin pauses posting: the review form says so, and works again once it is reopened', async ({
    page,
    request,
    browser,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'only an admin may pause posting');
    test.setTimeout(240_000);
    const handle = `mod_post_${browserName}_${Date.now().toString(36)}`;
    const memberContext = await publicContext(browser);
    try {
      // 1. A member with a visit has the review form open and filled in, while posting is open.
      const member = await memberContext.newPage();
      // The paused save's 503 is logged as a failed resource on the member's page.
      const memberWatch = await watchPublic(member, browserName, [/status of 503\b/]);
      await signUpMember(member, request, handle);
      const form = await openReviewForm(member, FORBIDDEN);
      await form
        .getByRole('group', { name: t('review_form_rating') })
        .getByLabel(stars(2))
        .check();
      const save = form.getByRole('button', { name: t('review_form_submit'), exact: true });
      const answer = () =>
        member.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/v1/reviews'));

      // 2. The admin pauses posting on the posting screen (a button, then its confirm step).
      await adminSignedIn(page, request, browserName);
      const nav = page.getByRole('navigation', { name: t('admin_nav_label') });
      await page.goto('/');
      await nav.getByRole('link', { name: t('admin_nav_posting'), exact: true }).click();
      await expect(page.getByText(t('admin_posting_open'), { exact: true })).toBeVisible();
      const pause = page.getByRole('button', { name: t('admin_posting_pause_do'), exact: true });
      await pause.click();
      await pause.click();
      await expect(page.getByText(t('admin_posting_paused'), { exact: true })).toBeVisible();

      // 3. The save answers 503 and the form says that posting is paused; it stays open.
      const paused = answer();
      await save.click();
      expect((await paused).status()).toBe(503);
      await expect(form.getByText(t('posting_paused'))).toBeVisible();

      // 4. Reopened, the same form saves.
      const reopen = page.getByRole('button', { name: t('admin_posting_open_do'), exact: true });
      await reopen.click();
      await reopen.click();
      await expect(page.getByText(t('admin_posting_open'), { exact: true })).toBeVisible();
      const created = answer();
      await save.click();
      expect((await created).status()).toBe(201);
      await expect(form).toHaveCount(0);
      memberWatch.check();
    } finally {
      await memberContext.close();
    }
  });
});
