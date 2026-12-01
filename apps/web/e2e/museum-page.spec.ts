import { expect, test } from './fixtures.ts';
import { expectFits, LAPTOP, museumPath, PHONE, spareMuseums, t } from './helpers.ts';

// P3g criteria 1, 2 and 6: the museum page (in the new order) and its reviews page for a visitor (signed out), on
// Chromium and WebKit at a phone's and a laptop's width: no sideways scroll, every target 44 px or more, the member's
// two actions take no room, the served HTML has no `style` attribute, and the "hide ratings" fold still hides the
// stars, numbers and review cards.
// The seeded museums (seed-e2e.ts): R2 has three reviews (two cards on the page and "Lees alle 3 reviews"), R1 one
// hostile review. The sparse museum is the first unrated spare museum: no review, so no reviews section.

const R1 = 'museum-catharijneconvent';
const R2 = 'nationaal-luchtvaartmuseum';
const VIEWPORTS = [PHONE, LAPTOP];

for (const size of VIEWPORTS) {
  test.describe(`at ${size.width} px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(size);
    });

    test('a museum with three reviews: two cards, "Lees alle 3 reviews", the member slot takes no room', async ({
      page,
      request,
    }) => {
      await page.goto(museumPath('nl', R2));
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const reviews = page.locator('section[aria-labelledby="museum-reviews"]');
      await expect(reviews.getByRole('heading', { level: 2, name: t('review_list_h') })).toBeVisible();
      await expect(reviews.locator('.review-card')).toHaveCount(2);
      const all = reviews.getByRole('link', { name: t('review_read_all').replace('{count}', '3') });
      await expect(all).toBeVisible();
      await expect(all).toHaveAttribute('href', `${museumPath('nl', R2)}/reviews`);
      // The order of the sections, top to bottom.
      const tops = await Promise.all(
        ['museum-practical', 'museum-score', 'museum-reviews', 'museum-facts'].map((id) =>
          page.locator(`#${id}`).evaluate((el) => el.getBoundingClientRect().top + window.scrollY),
        ),
      );
      expect(tops).toEqual([...tops].sort((a, b) => a - b));
      // The two actions and the own review are for members: a visitor's slots are not there at all.
      for (const slot of ['.visit-actions', '.my-review-slot']) {
        expect(await page.locator(slot).evaluate((el) => getComputedStyle(el).display), slot).toBe('none');
        expect(await page.locator(slot).evaluate((el) => el.getBoundingClientRect().height), slot).toBe(0);
      }
      await expectFits(page, 'main', 'the museum page with reviews');
      expect((await (await request.get(museumPath('nl', R2))).text()).includes(' style=')).toBe(false);
    });

    test('a sparse museum: the fallback in place of an image, no reviews section, nothing sideways', async ({
      page,
      request,
    }) => {
      const sparse = (await spareMuseums(request))[0] as { slug: string };
      await page.goto(museumPath('nl', sparse.slug));
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('.museum-hero .thumb')).toBeVisible();
      await expect(page.getByText(t('score_none'))).toBeVisible();
      await expect(page.locator('#museum-reviews')).toHaveCount(0);
      expect(await page.locator('.visit-actions').evaluate((el) => el.getBoundingClientRect().height)).toBe(0);
      await expectFits(page, 'main', 'the sparse museum page');
      expect((await (await request.get(museumPath('nl', sparse.slug))).text()).includes(' style=')).toBe(false);
    });

    test('the reviews page: the redrawn cards and the meters, nothing sideways, every target 44 px', async ({
      page,
    }) => {
      await page.goto(`${museumPath('nl', R2)}/reviews`);
      await expect(page.locator('.review-card')).toHaveCount(3);
      await expect(page.locator('.score-aspects meter').first()).toBeVisible();
      await expectFits(page, 'main', 'the reviews page');
    });
  });
}

test('the fold hides the stars, the numbers and the review cards of an unvisited museum', async ({ page }) => {
  // The flag the way hide-ratings.spec.ts finds it: one localStorage key that src/prefs.ts turns into the attribute.
  await page.addInitScript(() => localStorage.setItem('mjk-hide-ratings', '1'));
  await page.goto(museumPath('nl', R1));
  await expect(page.locator('html')).toHaveAttribute('data-hide-ratings', '');
  const bodies = await page.locator('.fold-body').all();
  expect(bodies.length, 'the score and the review card sit in folds').toBeGreaterThanOrEqual(2);
  for (const body of bodies) await expect(body).toBeHidden();
  for (const hidden of ['.score-mean', '.score-head .star-row', '.review-card .stars', '.review-card .review-body']) {
    const found = await page.locator(hidden).all();
    expect(found.length, hidden).toBeGreaterThan(0);
    for (const el of found) await expect(el, hidden).toBeHidden();
  }
  await expect(page.locator('.fold-show').first()).toBeVisible();
  // R2 has three reviews, so "Lees alle 3 reviews" renders: its count is folded too (A§11).
  await page.goto(museumPath('nl', R2));
  const all = page.getByRole('link', { name: t('review_read_all').replace('{count}', '3'), includeHidden: true });
  await expect(all).toHaveCount(1);
  await expect(all).toBeHidden();
});
