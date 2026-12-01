import { test as base, expect, type Page } from '@playwright/test';

declare global {
  interface Window {
    __mjkCsp?: (report: string) => void;
    __mjkCspSkipped?: () => void;
  }
}

/** WebKit's console error for its own <select> report (see the guard). */
const WEBKIT_SELECT =
  "console error: Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive of the Content Security Policy.";

/**
 * Chromium's own performance hint for the map on the image's software GL (SwiftShader): the map page alone, with no
 * test read-back, logs it as a console warning a few times per page (seen in P1d, Chromium 1.64.1's build). It says
 * nothing about our code, and WebKit never logs it.
 */
const GL_STALL =
  /^console warning: \[\.WebGL-[0-9a-fx]+\]GL Driver Message \(OpenGL, Performance, GL_CLOSE_PATH_NV, High\): GPU stall due to ReadPixels( \(this message will no longer repeat\))?$/;

/**
 * WebKit (Playwright 1.64.1's build) reports a same-origin fetch that a navigation aborts as a page error
 * "/<host><path> due to access control checks." (CI on PR #72: `/admin.mjk.test/api/v1/auth/altcha`; PR #71's
 * run: `/mjk.test/api/v1/me/marks`). A real access-control failure cannot happen on a request to the page's own
 * host, so in WebKit only exactly that form naming the page's own host is skipped; any other host still fails.
 */
const WEBKIT_ABORTED = /^\/([^/\s]+)\/\S* due to access control checks\.$/;

/**
 * WebKit (Playwright 1.65.1's build) notes our `Cross-Origin-Opener-Policy: same-origin` without COEP on a document
 * after the first one in a tab, JavaScript off included (CI on PR #58). We do not want cross-origin isolation: COEP
 * `require-corp` would put a CORP header on every `media.<domain>` image. Skipped exactly, in WebKit only.
 */
const WEBKIT_COEP =
  "console warning: This document is not cross-origin isolated because the Cross-Origin-Embedder-Policy header is missing (it must be 'require-corp'). window.crossOriginIsolated is false and SharedArrayBuffer is unavailable.";

export type PageWatch = { check(): void };

/**
 * The guard's checks on one page: no CSP violation, no request to a host other than the base URL's host or
 * `media.<domain>` (the base URL's host without a leading `admin.`; A§18), no console error or warning and no page
 * error. The fixture below watches the test's `page`; a spec that opens pages on a context of its own (helpers.ts
 * `publicContext`) watches each of them and calls `check()` at the end of the test.
 */
export async function watchPage(
  page: Page,
  opts: { baseURL: string; webkit: boolean; allowedConsole?: RegExp[] },
): Promise<PageWatch> {
  const { webkit, allowedConsole = [] } = opts;
  const violations: string[] = [];
  const urls: string[] = [];
  const problems: string[] = [];
  let skipped = 0;
  // The bindings survive navigations.
  await page.exposeFunction('__mjkCsp', (report: string) => violations.push(report));
  await page.exposeFunction('__mjkCspSkipped', () => skipped++);
  await page.addInitScript((webkit: boolean) => {
    // WebKit (Playwright 1.64.1's build) reports its own rendering of every <select> as one inline style
    // attribute. It does so on a bare <select> on a static page with no script at all (reproduced in P1c),
    // and Chromium reports nothing. The CSP stays as it is: the guard skips that first report per <select>
    // element, in WebKit only, and as many of the console errors it logs with it (WEBKIT_SELECT). A style= of
    // ours on a <select> is a second report and still fails, and Chromium and the SSR scans (build.test.ts)
    // see every other.
    const select = new WeakSet<Element>();
    document.addEventListener('securitypolicyviolation', (e) => {
      const t = e.target;
      if (webkit && e.violatedDirective === 'style-src-attr' && t instanceof HTMLSelectElement && !select.has(t)) {
        select.add(t);
        window.__mjkCspSkipped?.();
        return;
      }
      window.__mjkCsp?.(`${e.violatedDirective} ${e.blockedURI}`);
    });
  }, webkit);
  page.on('request', (req) => urls.push(req.url()));
  page.on('console', (m) => {
    if ((m.type() === 'error' || m.type() === 'warning') && !allowedConsole.some((re) => re.test(m.text())))
      problems.push(`console ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => {
    const aborted = webkit ? WEBKIT_ABORTED.exec(e.message) : null;
    if (aborted !== null && aborted[1] === new URL(page.url()).host) return;
    problems.push(`pageerror: ${e.message}`);
  });

  return {
    check() {
      const host = new URL(opts.baseURL).host;
      // The admin host's media origin is the public domain's (`media.mjk.test`), never `media.admin.mjk.test`.
      const allowed = new Set([host, `media.${host.replace(/^admin\./, '')}`]);
      const offHost = urls.filter((u) => /^(https?|wss?):/.test(u) && !allowed.has(new URL(u).host));
      expect(violations, 'CSP violations').toEqual([]);
      expect(offHost, 'requests to other hosts').toEqual([]);
      const own = problems.filter(
        (p) => !(p === WEBKIT_SELECT && skipped-- > 0) && !GL_STALL.test(p) && !(webkit && p === WEBKIT_COEP),
      );
      expect(own, 'console errors and page errors').toEqual([]);
    },
  };
}

/**
 * The guard every spec uses: `watchPage` on the test's page, asserted after each test that opened it. A spec that
 * expects a console error (a 404 page's "Failed to load resource") lists it in `allowedConsole`.
 */
export const test = base.extend<{ allowedConsole: RegExp[]; guard: undefined }>({
  allowedConsole: [[], { option: true }],
  guard: [
    async ({ page, baseURL, allowedConsole, browserName }, use) => {
      const watch = await watchPage(page, { baseURL: baseURL ?? '', webkit: browserName === 'webkit', allowedConsole });
      await use(undefined);
      watch.check();
    },
    { auto: true },
  ],
});

export { expect };
