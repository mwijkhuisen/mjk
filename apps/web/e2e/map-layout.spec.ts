import { expect, test } from './fixtures.ts';
import { LAPTOP, mapPath, mapPoints, openMap, PHONE, TAP, targetsIn } from './helpers.ts';

// P3i: the map page at a phone's and a laptop's width: no sideways scroll, 44 px targets in the map region, the
// legend and near me, and the column order (list left of the map from 64rem, below it before). Once bare and once
// with a card open through `?museum=`.

for (const withCard of [false, true]) {
  for (const size of [PHONE, LAPTOP]) {
    test(`the map page fits at ${size.width}${withCard ? ' with a card open' : ''}`, async ({ page, request }) => {
      await page.setViewportSize(size);
      const [museum] = await mapPoints(request);
      if (museum === undefined) throw new Error('no museum');
      await openMap(page, mapPath('nl', withCard ? `?museum=${museum.slug}` : ''));
      if (withCard) await expect(page.locator('#museum-map-card')).toBeVisible();

      expect(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
        'scrolls sideways',
      ).toBe(false);

      for (const scope of ['#museum-map-region', '#museum-map-legend', '#near-me']) {
        const targets = await targetsIn(page, scope);
        if (scope === '#museum-map-region')
          expect(targets.length, `${scope}: some targets`).toBeGreaterThan(withCard ? 4 : 3);
        for (const b of targets) {
          expect(b.width, `${scope}: "${b.text}" width`).toBeGreaterThanOrEqual(TAP - 0.01);
          expect(b.height, `${scope}: "${b.text}" height`).toBeGreaterThanOrEqual(TAP - 0.01);
        }
      }
      if (withCard) {
        // targetsIn skips a link that shares its parent with other text: the card's link is measured here.
        const link = await page.locator('#museum-map-card a.map-card__view').boundingBox();
        expect(link?.width ?? 0, 'the card link width').toBeGreaterThanOrEqual(TAP);
        expect(link?.height ?? 0, 'the card link height').toBeGreaterThanOrEqual(TAP);
      }
      const near = await targetsIn(page, '#near-me');
      expect(near.length, '#near-me: its button').toBeGreaterThan(0);

      const list = await page.locator('.map-page__list').boundingBox();
      const map = await page.locator('.map-page__map').boundingBox();
      if (list === null || map === null) throw new Error('no columns');
      if (size.width >= 1024) {
        expect(list.x + list.width, 'the list is left of the map').toBeLessThanOrEqual(map.x + 1);
        expect(list.y, 'the tops overlap').toBeLessThan(map.y + map.height);
        expect(map.y, 'the tops overlap').toBeLessThan(list.y + list.height);
      } else {
        expect(list.y, 'the list starts below the map column').toBeGreaterThanOrEqual(map.y + map.height - 1);
      }
    });
  }
}
