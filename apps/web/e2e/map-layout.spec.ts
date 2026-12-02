import { expect, test } from './fixtures.ts';
import { LAPTOP, LOCALES, mapPath, mapPoints, openMap, overlays, PHONE, TAP, targetsIn } from './helpers.ts';

// P3i: the map page at a phone's and a laptop's width: no sideways scroll, 44 px targets in the map region, the
// legend, near me, the filters and the list, and the column order (list left of the map from 64rem, below it before). Once bare and once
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

      for (const scope of [
        '#museum-map-region',
        '#museum-map-legend',
        '#near-me',
        '.map-page__filters',
        '.map-page__list',
      ]) {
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

// From 64rem the card (bottom left) and the legend (bottom right) share the map's bottom edge: they never overlap, at
// the narrowest two-column width too, in either language (the English legend is the wider).
for (const locale of LOCALES) {
  for (const size of [
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
  ]) {
    test(`${locale} ${size.width}: the open card and the legend are apart, both inside the map`, async ({
      page,
      request,
    }) => {
      await page.setViewportSize(size);
      const [museum] = await mapPoints(request);
      if (museum === undefined) throw new Error('no museum');
      await openMap(page, mapPath(locale, `?museum=${museum.slug}`));
      await expect(page.locator('#museum-map-card')).toBeVisible();
      const canvas = await page.locator('#museum-map canvas').boundingBox();
      if (canvas === null) throw new Error('no canvas');
      const boxes = await overlays(page);
      const card = boxes.find((b) => b.sel === '#museum-map-card');
      const legend = boxes.find((b) => b.sel === '#museum-map-legend');
      if (card === undefined || legend === undefined) throw new Error('no card or legend');
      for (const b of [card, legend]) {
        expect(b.left, `${b.sel} left`).toBeGreaterThanOrEqual(-0.5);
        expect(b.top, `${b.sel} top`).toBeGreaterThanOrEqual(-0.5);
        expect(b.right, `${b.sel} right`).toBeLessThanOrEqual(canvas.width + 0.5);
        expect(b.bottom, `${b.sel} bottom`).toBeLessThanOrEqual(canvas.height + 0.5);
      }
      const apart =
        card.right <= legend.left ||
        legend.right <= card.left ||
        card.bottom <= legend.top ||
        legend.bottom <= card.top;
      expect(apart, `card ${JSON.stringify(card)} and legend ${JSON.stringify(legend)} overlap`).toBe(true);
    });
  }
}
