import { expect, test } from './fixtures.ts';
import { expectFits, LAPTOP, PHONE, t } from './helpers.ts';

// P3j: the sign-in, the sign-up, the 404 page, the error page, the privacy page and the Over page in the new design,
// at a phone's and a laptop's width in both engines: no sideways scroll and every tap target 44 px (expectFits). All
// anonymous, so they run in the main pass. The guard of fixtures.ts covers the CSP, the hosts, the console and
// hydration on every page. The member's home page is checked in the @passport-layout pass (passport-layout.spec.ts).

test("the home page fits, with three recent reviews and the visitor's passport preview", async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: t('home_heading') })).toBeVisible();
  // The seed's five reviews are two days old; the newest three, each with its museum's link.
  const recent = page.getByRole('region', { name: t('home_recent_h') });
  await expect(recent.locator('.review-card')).toHaveCount(3);
  await expect(recent.locator('.review-card h3 a')).toHaveCount(3);
  const pitch = page.getByRole('region', { name: t('home_pitch_h') });
  await expect(pitch).toBeVisible();
  await expect(pitch.locator('.visit-stamp')).toHaveCount(3);
  await expect(pitch.getByRole('link', { name: t('passport_how') })).toHaveAttribute('href', '/over#passport');
  await expect(page.locator('.home-member')).toHaveCount(0);
  await expect(page.locator('.home-provinces a')).toHaveCount(12);
  await expectFits(page, 'main', 'the home page');
});

test('the sign-in card and the sign-up fit at 390 and 1280', async ({ page }) => {
  await page.goto('/inloggen');
  await expect(page.getByRole('heading', { level: 1, name: t('page_signin') })).toBeVisible();
  // The ALTCHA has solved first: a mode switch unmounts it, and a cut challenge fetch is a WebKit console error.
  await expect(page.getByRole('button', { name: t('action_send_code') })).toBeEnabled({ timeout: 30_000 });
  await expectFits(page, 'main', 'the sign-in');
  // "Gebruik een wachtwoord" shows the password field and no ALTCHA; the way back is one button.
  await page.getByRole('button', { name: t('auth_use_password') }).click();
  await expect(page.getByLabel(t('field_password'), { exact: true })).toBeFocused();
  await expect(page.getByRole('button', { name: t('action_signin'), exact: true })).toBeVisible();
  await expectFits(page, 'main', 'the sign-in by password');
  await page.getByRole('button', { name: t('auth_use_code') }).click();
  await expect(page.getByRole('button', { name: t('action_send_code') })).toBeEnabled({ timeout: 30_000 });

  await page.getByRole('button', { name: t('auth_signup_heading') }).click();
  await expect(page.getByRole('heading', { level: 1, name: t('auth_signup_h') })).toBeVisible();
  await expect(page.getByRole('button', { name: t('action_signup') })).toBeVisible();
  await expectFits(page, 'main', 'the sign-up');
});

test.describe('a missing page', () => {
  // Chromium logs the document's own 404 status as a console error.
  test.use({ allowedConsole: [/Failed to load resource: the server responded with a status of 404/] });
  test('the 404 page offers the search and the way home, without script', async ({ page }) => {
    const response = await page.goto('/deze-zaal-bestaat-niet');
    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { level: 1, name: t('not_found_h') })).toBeVisible();
    await expect(page.locator('script')).toHaveCount(0);
    await expect(page.getByRole('link', { name: t('back_home') })).toHaveAttribute('href', '/');
    await expectFits(page, 'main', 'the 404 page');
    // The GET form leads to the search page with the query.
    await page.getByLabel(t('field_q')).fill('molen');
    await page.getByRole('button', { name: t('action_search') }).click();
    await expect(page).toHaveURL(/\/zoeken\?q=molen$/);
  });
});

test.describe('a failed read', () => {
  // One pattern: test.use reads a two-element array as [value, options].
  test.use({ allowedConsole: [/Failed to load resource: the server responded with a status of 500|api_500/] });
  test('the error page offers a retry of the same route and the way home', async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() =>
      Object.keys(document.getElementById('app') ?? {}).some((k) => k.startsWith('__reactContainer')),
    );
    await page.route(/\/api\/v1\/museums(\?|$)/, (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"internal"}' }),
    );
    await page
      .getByRole('banner')
      .getByRole('link', { name: t('page_museums') })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: t('page_error') })).toBeVisible();
    await expect(page.getByRole('link', { name: t('error_retry') })).toHaveAttribute('href', '/musea');
    await expect(page.getByRole('link', { name: t('back_home') })).toHaveAttribute('href', '/');
    await expectFits(page, 'main', 'the error page');
  });
});

test('the privacy page and the Over page fit, with their contents', async ({ page }) => {
  await page.goto('/privacy');
  await expect(page.getByRole('navigation', { name: t('legal_contents') })).toBeVisible();
  await expectFits(page, 'main', 'the privacy page');

  await page.goto('/over');
  await expect(page.getByRole('heading', { level: 1 })).toContainText(t('page_about').replace(' {brand}', ''));
  for (const id of ['what', 'not-affiliated', 'passport', 'sources'])
    await expect(page.locator(`#${id}`)).toHaveCount(1);
  // Every link on the Over page is inside running text (no tap target of its own): only the sideways scroll.
  for (const size of [PHONE, LAPTOP]) {
    await page.setViewportSize(size);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(wide, `the Over page at ${size.width}: scrolls sideways`).toBe(false);
  }
  // The footer links the Over page on every page.
  await expect(page.getByRole('contentinfo').locator('a[href="/over"]')).toHaveCount(1);
});
