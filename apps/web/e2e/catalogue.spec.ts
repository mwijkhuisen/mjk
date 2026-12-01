import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { t } from './helpers.ts';

// P3f criterion 7: the list, a search and a province page in the new design, on Chromium and WebKit at a phone's and
// a laptop's width: nothing scrolls sideways, every tap target is 44 px or more, the province outlines resolve
// through <use>, and the filters, chips, sort links and pager work in the browser. The CSP guard of fixtures.ts
// covers every page (the WebKit <select> rule of CLAUDE.md applies to the filter selects).

const TAP = 44;
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 720 };
const VIEWPORTS = [
  { name: '390', size: PHONE },
  { name: '1280', size: LAPTOP },
];
const PAGES = ['/musea', '/zoeken?q=museum', '/provincie/noord-holland'];

type Target = { text: string; width: number; height: number };

/**
 * Every visible tap target in `main`: links, buttons, summaries, selects and fields. A checkbox or radio counts by
 * its label (the label is the target), and a link inside running text is exempt (WCAG 2.5.8's inline exception).
 */
function targets(page: Page): Promise<Target[]> {
  return page.evaluate(() => {
    const out: { text: string; width: number; height: number }[] = [];
    const seen = new Set<Element>();
    for (const el of document.querySelectorAll('main a, main button, main summary, main select, main input')) {
      let box: Element = el;
      if (el instanceof HTMLInputElement) {
        if (el.type === 'hidden') continue;
        if (el.type === 'checkbox' || el.type === 'radio') box = el.closest('label') ?? el;
      }
      if (el instanceof HTMLAnchorElement) {
        const p = el.closest('p');
        if (p !== null && (p.textContent ?? '').trim() !== (el.textContent ?? '').trim()) continue;
      }
      if (seen.has(box)) continue;
      seen.add(box);
      const r = box.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || !box.checkVisibility()) continue;
      out.push({ text: (box.textContent ?? '').trim().slice(0, 40) || box.tagName, width: r.width, height: r.height });
    }
    return out;
  });
}

async function expectTargets(page: Page, where: string) {
  const list = await targets(page);
  expect(list.length, `${where}: some targets`).toBeGreaterThan(3);
  for (const b of list) {
    expect(b.width, `${where}: "${b.text}" width`).toBeGreaterThanOrEqual(TAP - 0.01);
    expect(b.height, `${where}: "${b.text}" height`).toBeGreaterThanOrEqual(TAP - 0.01);
  }
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

for (const path of PAGES) {
  for (const { name, size } of VIEWPORTS) {
    test.describe(`${path} at ${name} px`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize(size);
        await page.goto(path);
        await expect(page.locator('.card-list .museum-card').first()).toBeVisible();
      });

      test('nothing scrolls sideways and every tap target is 44 px or more', async ({ page }) => {
        expect(await sideways(page)).toBe(false);
        await expectTargets(page, `${path} ${name}`);
      });

      test('the filters: behind "Filters · n" on a phone, a side column from 64rem', async ({ page }) => {
        const category = page.locator('#f-category');
        const summary = page.locator('summary.filters-panel__button');
        if (size === PHONE) {
          await expect(category).toBeHidden();
          await summary.click();
          await expect(category).toBeVisible();
          expect(await sideways(page)).toBe(false);
          await expectTargets(page, `${path} ${name}, panel open`);
        } else {
          await expect(summary).toBeHidden();
          await expect(category).toBeVisible();
        }
      });

      test('the place graphics draw the province outlines through <use>', async ({ page }) => {
        const own = page.locator('svg.place use.place__own').first();
        await expect(own).toBeAttached();
        const box = await own.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { width: r.width, height: r.height };
        });
        expect(box.width).toBeGreaterThan(0);
        expect(box.height).toBeGreaterThan(0);
        await expect(page.locator('svg.province-defs path')).toHaveCount(12);
      });
    });
  }
}

test.describe('the list in use', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(LAPTOP);
  });

  test('the pager says where you are, and "Vorige" comes back to the same page', async ({ page }) => {
    await page.goto('/musea');
    const pager = page.locator('nav.pager');
    await expect(pager.locator('.pager__position')).toHaveText(/^1–20 /);
    const first = await page.locator('.museum-card__name').first().textContent();
    await pager.getByRole('link', { name: t('pager_next') }).click();
    await expect(page).toHaveURL(/[?&]cursor=/);
    await expect(pager.locator('.pager__position')).toHaveText(/^21–40 /);
    await pager.getByRole('link', { name: t('pager_prev') }).click();
    await expect(pager.locator('.pager__position')).toHaveText(/^1–20 /);
    await expect(page).not.toHaveURL(/cursor=/);
    await expect(page.locator('.museum-card__name').first()).toHaveText(first ?? '');
  });

  test('the sort links change only `sort`', async ({ page }) => {
    await page.goto('/musea?category=art');
    await page
      .locator('nav.sort')
      .getByRole('link', { name: t('sort_name') })
      .click();
    await expect(page).toHaveURL(/\/musea\?category=art&sort=name$/);
    await expect(page.locator('nav.sort').getByRole('link', { name: t('sort_name') })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  test('a chip drops its filter and keeps the others', async ({ page }) => {
    await page.goto('/musea?province=NL-NH&category=art');
    await expect(page.locator('summary.filters-panel__button')).toHaveText(/· 2/);
    await page.locator('ul.chips a').first().click();
    await expect(page).toHaveURL(/\/musea\?category=art$/);
    await expect(page.locator('ul.chips a')).toHaveCount(1);
  });

  test('the filter form submits as GET and keeps the sort', async ({ page }) => {
    await page.goto('/musea?sort=name');
    await page.locator('#f-category').selectOption('history');
    await page.getByRole('button', { name: t('filters_show') }).click();
    await expect(page).toHaveURL(/\/musea\?category=history&sort=name$/);
  });

  test('the search field suggests museum names after hydration', async ({ page }) => {
    await page.goto('/zoeken?q=museum');
    const field = page.locator('#s-q');
    await field.fill('rijks');
    await expect(page.locator('#s-q-names option').first()).toBeAttached();
  });
});
