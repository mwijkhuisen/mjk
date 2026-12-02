import { expect, test } from './fixtures.ts';
import {
  findIsolated,
  LAPTOP,
  LOCALES,
  mapPath,
  mapPoints,
  museumPath,
  openMap,
  overlays,
  PHONE,
  rendered,
  zoomOf,
} from './helpers.ts';

// P1d criterion: the national view shows clusters, a tap on a cluster zooms in, a tap on a museum opens the card
// with a link to its page (A§15.3). The map is read through the element property `mjkMap` of #museum-map.
// P3i: the national view at a phone's and a laptop's width, and a cluster is only tapped where nothing sits over it.

for (const size of [PHONE, LAPTOP]) {
  test(`${size.width}: the national view shows clusters, far fewer than the museums, and a tap on one zooms in`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize(size);
    const all = await mapPoints(request);
    expect(all.length, 'the seeded points').toBeGreaterThan(1000);
    await openMap(page, mapPath('nl'));
    // The clustered layer is drawn once the source has loaded its tiles.
    await expect.poll(async () => (await rendered(page)).length, { timeout: 15_000 }).toBeGreaterThan(0);
    // The whole country is in view (the NL_BOX of @mjk/contracts): maxBounds must leave room for a wide canvas.
    const view = await page.evaluate(() => {
      const b = (
        document.getElementById('museum-map') as unknown as { mjkMap: import('maplibre-gl').Map }
      ).mjkMap.getBounds();
      return { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
    });
    expect(view.west, 'the national view reaches Zeeland').toBeLessThanOrEqual(3.2);
    expect(view.east, 'the national view reaches Twente').toBeGreaterThanOrEqual(7.3);
    expect(view.south, 'the national view reaches Limburg').toBeLessThanOrEqual(50.7);
    expect(view.north, 'the national view reaches Groningen').toBeGreaterThanOrEqual(53.7);
    const features = await rendered(page);
    const clusters = features.filter((f) => f.cluster);
    expect(clusters.length, 'clusters at the national view').toBeGreaterThan(0);
    expect(features.length, `${features.length} rendered features for ${all.length} points`).toBeLessThan(
      all.length / 4,
    );
    const before = await zoomOf(page);
    await page.locator('#museum-map').scrollIntoViewIfNeeded();
    const box = await page.locator('#museum-map canvas').boundingBox();
    if (box === null) throw new Error('no canvas');
    // The biggest cluster that is clear of the canvas edge and, by their own boxes, of the controls, the legend
    // and the card (30 px around each).
    const over = await overlays(page);
    const tappable = clusters.filter(
      (f) =>
        f.x > 40 &&
        f.y > 40 &&
        f.x < box.width - 40 &&
        f.y < box.height - 40 &&
        // the visible part of the canvas: a phone's map may reach below the fold
        box.y + f.y > 0 &&
        box.y + f.y < size.height &&
        over.every((o) => f.x < o.left - 30 || f.x > o.right + 30 || f.y < o.top - 30 || f.y > o.bottom + 30),
    );
    expect(tappable.length, 'a cluster clear of everything').toBeGreaterThan(0);
    const biggest = tappable.reduce((a, b) => (b.count > a.count ? b : a));
    await page.mouse.click(box.x + biggest.x, box.y + biggest.y);
    await expect
      .poll(() => zoomOf(page), { message: 'the zoom after a tap on a cluster' })
      .toBeGreaterThan(before + 0.5);
    await expect(page.locator('#museum-map-card')).toHaveCount(0);
  });
}

for (const locale of LOCALES) {
  test(`${locale}: a tap on a museum opens its card with a link to its page`, async ({ page, request }) => {
    // A museum with no other feature within 60 px at zoom 15, so a tap finds only it (and the card, which opens
    // over the bottom edge, never covers a neighbour).
    const all = await mapPoints(request);
    await openMap(page, mapPath(locale));
    const museum = await findIsolated(page, all, (p) => p.name_en !== null);
    const target = (await rendered(page)).find((f) => f.id === museum.slug);
    await page.locator('#museum-map').scrollIntoViewIfNeeded();
    const box = await page.locator('#museum-map canvas').boundingBox();
    if (target === undefined || box === null) throw new Error('no marker');
    await page.mouse.click(box.x + target.x, box.y + target.y);

    const card = page.locator('#museum-map-card');
    await expect(card).toBeVisible();
    await expect(card.getByRole('heading', { level: 3 })).toHaveText(
      locale === 'en' ? (museum.name_en as string) : museum.name,
    );
    await expect(card.locator('a')).toHaveAttribute('href', museumPath(locale, museum.slug));
    await expect(card).toBeFocused();

    await page.locator('#museum-map-card-close').click();
    await expect(card).toHaveCount(0);
  });
}
