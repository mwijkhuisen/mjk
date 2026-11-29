import { expect, test } from './fixtures.ts';
import { ADMIN_URL, adminHeaderFindings, adminSignedIn, owner, PREVIEW_PATH, t, watchResponses } from './helpers.ts';

// P3c WP2.6 (A§15.6, E6): every response the admin host gives while the SPA loads and a moderator works carries the
// admin CSP, `Cache-Control: private, no-store`, `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`;
// a preview of a pending photo keeps `default-src 'none'; sandbox` instead of the CSP and has the other three. The
// guard of fixtures.ts fails on any CSP violation. The title carries @photos: the admin sign-in shares its session
// with admin-flows.spec.ts (helpers.ts adminSignedIn), and that spec's photos make a real preview; stack.sh runs
// the @photos pass after clearing the code buckets.

test.use({
  baseURL: ADMIN_URL,
  // The file's one test: the signed-out SPA's 401, and the preview probe's 404 when no pending photo exists.
  allowedConsole: [/status of (401|404)\b/],
});

test('@photos the admin host sends its headers on every response of the SPA, and a preview keeps its sandbox', async ({
  page,
  request,
  browserName,
}) => {
  test.setTimeout(240_000);
  const seen = watchResponses(page, new URL(ADMIN_URL).host);
  await page.setExtraHTTPHeaders({ 'cf-access-jwt-assertion': owner(browserName).jwt });

  // Signed out: the SPA's page, its assets, its 401 and the sign-in form.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: t('admin_title'), level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: t('auth_code_heading') })).toBeVisible();

  // Signed in (another spec's session when it has made one, else our own): the queue, then another screen.
  await adminSignedIn(page, request, browserName, 120_000);
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: t('admin_nav_label') });
  await expect(page.getByRole('heading', { name: t('admin_nav_queue'), level: 1 })).toBeVisible();
  await nav.getByRole('link', { name: t('admin_nav_photos'), exact: true }).click();
  await expect(page.getByRole('heading', { name: t('admin_nav_photos'), level: 1 })).toBeVisible();
  await expect(page.getByText(t('admin_photos_empty')).or(page.locator('main article').first())).toBeVisible();
  await nav.getByRole('link', { name: t('admin_nav_posting'), exact: true }).click();
  await expect(page.getByRole('heading', { name: t('admin_nav_posting'), level: 1 })).toBeVisible();

  // A preview: of a pending photo when the queue holds one (the photo screen loads it), else a probe of an id that
  // is not one (Caddy sets the sandbox headers by path, so a 404 carries them too).
  const before = (await seen.all()).filter((r) => PREVIEW_PATH.test(r.url.pathname));
  if (before.length === 0) {
    const status = await page.evaluate(
      async (id) => (await fetch(`/api/admin/media/${id}/preview?w=400`)).status,
      crypto.randomUUID(),
    );
    expect([404, 403]).toContain(status);
  }
  await expect
    .poll(async () => (await seen.all()).filter((r) => PREVIEW_PATH.test(r.url.pathname)).length)
    .toBeGreaterThan(0);
  const all = await seen.all();
  expect(all.some((r) => r.headers['content-type']?.includes('text/html'))).toBe(true); // the SPA's page
  expect(all.some((r) => r.url.pathname.startsWith('/api/admin/queue'))).toBe(true);
  expect(adminHeaderFindings(all)).toEqual([]);
});
