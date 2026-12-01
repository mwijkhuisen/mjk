import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { t } from './helpers.ts';

// P3e criteria 3, 4 and 7: the one-row 56 px header, its menu, the footer and the signed-in hint, on Chromium and
// WebKit at a phone's and a laptop's width. Text comes from the message files (helpers.ts `t`).

const TAP = 44;
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 720 };
const VIEWPORTS = [
  { name: '390', size: PHONE },
  { name: '1280', size: LAPTOP },
];
const PATHS = ['/', '/musea'];

type Box = { text: string; top: number; bottom: number; width: number; height: number };

/** The visible elements of a selector (an element with no box, like a closed menu's links, is not visible). */
async function boxes(page: Page, selector: string): Promise<Box[]> {
  return page.evaluate((sel) => {
    const out: Box[] = [];
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || !el.checkVisibility()) continue;
      out.push({
        text: (el.textContent ?? '').trim().slice(0, 30) || el.tagName,
        top: r.top,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      });
    }
    return out;
  }, selector);
}

function expectTargets(list: Box[], where: string) {
  expect(list.length, `${where}: some targets`).toBeGreaterThan(0);
  for (const b of list) {
    expect(b.width, `${where}: "${b.text}" width`).toBeGreaterThanOrEqual(TAP - 0.01);
    expect(b.height, `${where}: "${b.text}" height`).toBeGreaterThanOrEqual(TAP - 0.01);
  }
}

for (const path of PATHS) {
  for (const { name, size } of VIEWPORTS) {
    test.describe(`${path} at ${name} px`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize(size);
        await page.goto(path);
        await expect(page.locator('header.masthead')).toBeVisible();
      });

      test('the header is --header-height high and one row', async ({ page }) => {
        const header = page.locator('header.masthead');
        const token = await page.evaluate(() => {
          const probe = document.createElement('div');
          probe.style.height = 'var(--header-height)';
          document.body.append(probe);
          const px = probe.getBoundingClientRect().height;
          probe.remove();
          return px;
        });
        expect(token).toBe(56);
        const bar = (await header.boundingBox()) as { y: number; height: number };
        expect(bar.height).toBe(token);
        // The bar's children, the nav's and the links of the bar list: every visible one lies inside the bar's own
        // vertical range, so nothing wrapped to a second row.
        const kids = await boxes(page, '.masthead > *, .masthead__nav > *, .masthead__bar > li');
        expect(kids.length).toBeGreaterThan(2);
        for (const k of kids) {
          expect(k.top, `"${k.text}" top`).toBeGreaterThanOrEqual(bar.y - 0.5);
          expect(k.bottom, `"${k.text}" bottom`).toBeLessThanOrEqual(bar.y + bar.height + 0.5);
        }
      });

      test('nothing scrolls sideways', async ({ page }) => {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        expect(wide).toBe(false);
      });

      test('every link and the menu button in the header and the footer is 44 px or more', async ({ page }) => {
        expectTargets(await boxes(page, 'header.masthead a, header.masthead summary'), 'header');
        expectTargets(await boxes(page, 'footer.site-footer a'), 'footer');
      });

      if (size === PHONE) {
        test('the open menu: one set of 48 px rows, the current section marked', async ({ page }) => {
          const summary = page.locator('header.masthead summary');
          await expect(summary).toBeVisible();
          await expect(page.locator('.masthead__bar')).toBeHidden();
          await summary.click();
          await expect(page.locator('details.menu')).toHaveAttribute('open', '');
          const rows = await boxes(page, '.menu__panel a');
          expect(rows.length).toBeGreaterThanOrEqual(6); // 4 sections, the account item, the language link
          expectTargets(rows, 'menu');
          // The visible set is one set: "Inloggen" for a visitor, and "Mijn account" is not there.
          const panelLinks = page.locator('.menu__panel');
          await expect(panelLinks.getByRole('link', { name: t('page_museums'), exact: true })).toBeVisible();
          await expect(panelLinks.getByRole('link', { name: t('page_signin'), exact: true })).toBeVisible();
          await expect(panelLinks.getByRole('link', { name: t('nav_account'), exact: true })).toBeHidden();
          // The panel overlays the page under the bar and fits the screen.
          const panel = (await page.locator('.menu__panel').boundingBox()) as { y: number; height: number };
          expect(panel.y).toBeGreaterThanOrEqual(56 - 0.5);
          expect(panel.y + panel.height).toBeLessThanOrEqual(size.height + 0.5);
          if (path === '/musea') {
            await expect(page.locator('.menu__panel a[aria-current="page"]')).toHaveText(t('page_museums'));
          }
          // Escape closes it and gives the summary the focus (client-side behaviour after hydration).
          await summary.focus(); // a click may not focus a <summary> in every engine
          await page.keyboard.press('Escape');
          await expect(page.locator('details.menu')).not.toHaveAttribute('open', '');
          await expect(summary).toBeFocused();
        });
      } else {
        test('from 64rem the links sit in the bar and the menu is gone', async ({ page }) => {
          await expect(page.locator('header.masthead summary')).toBeHidden();
          const bar = page.locator('.masthead__bar');
          for (const key of ['page_museums', 'page_map', 'page_passport', 'page_wishlist', 'page_signin'] as const) {
            await expect(bar.getByRole('link', { name: t(key), exact: true })).toBeVisible();
          }
          await expect(bar.getByRole('link', { name: t('page_search'), exact: true })).toBeVisible();
          await expect(bar.getByRole('link', { name: t('lang_switch'), exact: true })).toBeVisible();
        });
      }

      test('the hint-less page shows "Inloggen" and no "Mijn account", and the slots collapse', async ({ page }) => {
        await expect(page.locator('html')).not.toHaveAttribute('data-member', /.*/);
        const visible = page.locator(size === PHONE ? '.masthead__nav' : '.masthead__bar');
        if (size === PHONE) await page.locator('header.masthead summary').click();
        await expect(visible.getByRole('link', { name: t('page_signin'), exact: true })).toBeVisible();
        await expect(visible.getByRole('link', { name: t('nav_account'), exact: true })).toBeHidden();
        if (path === '/musea') {
          const min = await page.locator('.marks-filter-slot').evaluate((el) => getComputedStyle(el).minHeight);
          expect(min).toBe('0px');
        }
      });
    });
  }
}

// WCAG 2.4.11: a focused element is never hidden under the sticky header. Tab through the list page; when a
// browser's Tab skips links (WebKit on macOS does by default; Playwright's build is expected to follow the
// standard), the fallback focuses the page's links in turn with locator.focus() and asserts the same.
for (const { name, size } of VIEWPORTS) {
  test(`/musea at ${name} px: a focused element is never under the sticky header`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/musea');
    await expect(page.locator('header.masthead')).toBeVisible();
    const probe = () =>
      page.evaluate(() => {
        const el = document.activeElement;
        const header = document.querySelector('header.masthead');
        if (!el || !header || el === document.body) return null;
        const r = el.getBoundingClientRect();
        return {
          tag: el.tagName,
          label: (el.textContent ?? el.getAttribute('name') ?? '').trim().slice(0, 30),
          // 2 = the header precedes the element in the document; the skip link and the header's own items do not count.
          below: !header.contains(el) && (header.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
          top: r.top,
          tiny: r.width <= 1 && r.height <= 1,
          headerBottom: header.getBoundingClientRect().bottom,
        };
      });
    const stops = [];
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab');
      const stop = await probe();
      if (stop) stops.push(stop);
    }
    if (!stops.some((s) => s.tag === 'A' && s.below)) {
      // Tab did not reach a link (the browser's own setting): focus the links in turn instead.
      stops.length = 0;
      const links = page.locator('main a, footer a');
      const count = Math.min(await links.count(), 30);
      for (let i = 0; i < count; i++) {
        await links.nth(i).focus();
        const stop = await probe();
        if (stop) stops.push(stop);
      }
    }
    const below = stops.filter((s) => s.below && !s.tiny);
    expect(below.length, 'some focus stops below the header').toBeGreaterThan(5);
    for (const s of below) {
      expect(s.top, `${s.tag} "${s.label}" top`).toBeGreaterThanOrEqual(s.headerBottom - 0.5);
    }
  });
}

// WCAG 2.4.11 with the menu open: focus that leaves the panel closes it, so the panel never covers the focused
// element; a click on a row still navigates.
test('at 390 px, Tab past the open menu closes it and a row click still navigates', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto('/musea');
  const menu = page.locator('details.menu');
  const summary = page.locator('header.masthead summary');
  await summary.click();
  await expect(menu).toHaveAttribute('open', '');
  await page.locator('.menu__panel a:visible').last().focus();
  await page.keyboard.press('Tab');
  await expect(menu).not.toHaveAttribute('open', '');
  const focused = await page.evaluate(() => {
    const el = document.activeElement;
    const header = document.querySelector('header.masthead');
    if (!el || !header || el === document.body || header.contains(el)) return null;
    return { top: el.getBoundingClientRect().top, headerBottom: header.getBoundingClientRect().bottom };
  });
  expect(focused, 'focus left the header').not.toBeNull();
  expect(focused?.top ?? 0).toBeGreaterThanOrEqual((focused?.headerBottom ?? 0) - 0.5);

  await page.goto('/');
  await summary.click();
  await expect(menu).toHaveAttribute('open', '');
  await page
    .locator('.menu__panel')
    .getByRole('link', { name: t('page_museums'), exact: true })
    .click();
  await expect(page).toHaveURL(/\/musea$/);
  await expect(menu).not.toHaveAttribute('open', '');
  await expect(page.locator('.menu__panel a[aria-current="page"]')).toHaveText(t('page_museums'));
});

test('the fonts load and the guard sees no CSP report', async ({ page }) => {
  const font = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('.woff2') && r.status() === 200);
  await page.goto('/');
  await font;
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() => ({
    check: document.fonts.check('16px "Atkinson Hyperlegible Next"'),
    faces: [...document.fonts].filter((f) => f.family.includes('Atkinson') && f.status === 'loaded').length,
  }));
  expect(loaded.check).toBe(true);
  expect(loaded.faces).toBeGreaterThan(0);
});

test('the signed-in hint sets <html data-member> before the first paint and shows "Mijn account"', async ({ page }) => {
  await page.setViewportSize(LAPTOP);
  // The hint may be cleared later, when /me/marks answers signed out; the state that counts is the first paint's.
  await page.addInitScript(() => {
    localStorage.setItem('mjk-member', '1');
    document.addEventListener('DOMContentLoaded', () => {
      const slot = document.querySelector('.marks-filter-slot');
      const shown = (sel: string) => document.querySelector(sel)?.checkVisibility() ?? null;
      (window as unknown as { __first: unknown }).__first = {
        member: document.documentElement.hasAttribute('data-member'),
        minHeight: slot ? getComputedStyle(slot).minHeight : null,
        memberItem: shown('.masthead__bar .nav-member'),
        visitorItem: shown('.masthead__bar .nav-visitor'),
      };
    });
  });
  const marks = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/me/marks');
  await page.goto('/musea');
  await marks;
  const first = await page.evaluate(
    () =>
      (
        window as unknown as {
          __first: { member: boolean; minHeight: string; memberItem: boolean; visitorItem: boolean };
        }
      ).__first,
  );
  expect(first.member).toBe(true);
  expect(Number.parseFloat(first.minHeight)).toBeGreaterThan(0);
  expect(first.memberItem).toBe(true);
  expect(first.visitorItem).toBe(false);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the menu opens and closes with its button', async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto('/');
    const summary = page.locator('header.masthead summary');
    const first = page.locator('.menu__panel a').first();
    await expect(first).toBeHidden();
    await summary.click();
    await expect(first).toBeVisible();
    await summary.click();
    await expect(first).toBeHidden();
  });
});
