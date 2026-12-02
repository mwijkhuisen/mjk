import { expect, test } from './fixtures.ts';
import { normalMuseum } from './helpers.ts';

// P3d criterion 8 (A§13.2): browsing without an account sets no cookie and writes no device storage, so the site
// needs no banner. A request to any host but <domain> and media.<domain> fails every spec (fixtures.ts).
test('an anonymous visit sets no cookie and no local storage', async ({ page, request }) => {
  const museum = await normalMuseum(request);
  for (const path of ['/', '/musea', `/musea/${museum.slug}`, '/privacy', '/en/terms', '/over', '/inloggen']) {
    await page.goto(path);
    await expect(page.locator('main')).toBeVisible();
  }
  expect(await page.context().cookies()).toEqual([]);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
});

// Criterion 5 (A§15.1, invariant 8): `ssr` never sees a session, so the bytes do not depend on the
// request's credentials, and a page sets no cookie. Through Caddy, which deletes Cookie and Authorization.
test('a page is the same for an anonymous and a credentialed request', async ({ request }) => {
  const museum = await normalMuseum(request);
  const sid = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const credentials = { Cookie: `__Host-mjk_sid=${sid}; other=1`, Authorization: 'Bearer x' };
  for (const path of ['/', '/musea', `/musea/${museum.slug}`, '/does-not-exist']) {
    // Other specs write reviews meanwhile, and each write moves the rank order of /musea (stats_recompute): the
    // credentialed request is compared only with an anonymous answer that did not change around it.
    let compared = false;
    for (let attempt = 0; attempt < 5 && !compared; attempt++) {
      const plain = await request.get(path);
      const withCreds = await request.get(path, { headers: credentials });
      const after = await request.get(path);
      expect(plain.headers()['set-cookie'], path).toBeUndefined();
      expect(withCreds.headers()['set-cookie'], path).toBeUndefined();
      if (!(await plain.body()).equals(await after.body())) continue;
      expect(withCreds.status(), path).toBe(plain.status());
      expect((await withCreds.body()).equals(await plain.body()), `${path}: same bytes`).toBe(true);
      compared = true;
    }
    expect(compared, `${path}: an anonymous answer that held still for one credentialed request`).toBe(true);
  }
});

// P3j (A§15.1): the home page is one document for everyone, and a visitor without the member hint makes no api
// request from it: the public data comes in the page's mjk-state, and the member's block never starts.
test('the home page asks the api nothing without the member hint', async ({ page }) => {
  const api: string[] = [];
  page.on('request', (req) => {
    if (new URL(req.url()).pathname.startsWith('/api/')) api.push(req.url());
  });
  await page.goto('/');
  await page.waitForFunction(() =>
    Object.keys(document.getElementById('app') ?? {}).some((k) => k.startsWith('__reactContainer')),
  );
  await page.waitForLoadState('networkidle');
  expect(api).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.hasAttribute('data-member'))).toBe(false);
});
