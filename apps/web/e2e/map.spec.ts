import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import {
  findIsolated,
  jumpTo,
  LAPTOP,
  LOCALES,
  mapPath,
  mapPoints,
  messages,
  museumPath,
  openMap,
  PHONE,
  type Point,
  rendered,
} from './helpers.ts';

// P1d criterion "Playwright on fixture tiles from the S3 stand-in under the production CSP" (A§15.3, A§18): the map
// renders on /kaart and /en/map, its canvas is not blank, its worker is a same-origin URL, the tiles come from
// media.<domain> with Range (206), the attribution is our fixed text and no list or museum page loads MapLibre.
// The guard (fixtures.ts) fails each test on a CSP violation, a request to any host but <domain> and
// media.<domain>, and a console error or warning.

const MAP_CHUNK = /\/assets\/(createMap|maplibre-gl-worker|style-nl|style-en)-[^/]+\.(js|css)$/;

/**
 * The number of distinct colours (5 bits per channel) of the basemap: the museum layers are hidden, then the canvas
 * is copied inside a render frame. The map has no `preserveDrawingBuffer`, so the buffer is only readable until the
 * frame is presented; and a Playwright screenshot is no way in WebKit, where it injects an inline <style> that the
 * CSP (rightly) blocks.
 */
const colourCount = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const map = (document.getElementById('museum-map') as { mjkMap?: import('maplibre-gl').Map } | null)?.mjkMap;
        if (map === undefined) return reject(new Error('no map'));
        for (const layer of ['museum-clusters', 'museum-cluster-count', 'museum-points'])
          map.setLayoutProperty(layer, 'visibility', 'none');
        map.once('idle', () => {
          map.once('render', () => {
            const canvas = map.getCanvas();
            const copy = document.createElement('canvas');
            copy.width = canvas.width;
            copy.height = canvas.height;
            const ctx = copy.getContext('2d') as CanvasRenderingContext2D;
            ctx.drawImage(canvas, 0, 0);
            const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
            const seen = new Set<number>();
            for (let i = 0; i < data.length; i += 4)
              seen.add(((data[i] ?? 0) >> 3) | (((data[i + 1] ?? 0) >> 3) << 5) | (((data[i + 2] ?? 0) >> 3) << 10));
            resolve(seen.size);
          });
          map.triggerRepaint();
        });
        map.triggerRepaint();
      }),
  );

for (const locale of LOCALES) {
  test(`${locale}: the map is ready, drawn, same-origin and served in ranges by media.<domain>`, async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL ?? '').origin;
    const requests: string[] = [];
    const tiles: { url: string; status: number }[] = [];
    const workers: string[] = [];
    page.on('request', (req) => requests.push(req.url()));
    page.on('response', (res) => {
      if (res.url().startsWith('https://media.mjk.test/tiles/')) tiles.push({ url: res.url(), status: res.status() });
    });
    page.on('worker', (w) => workers.push(w.url()));

    await openMap(page, mapPath(locale));
    await expect(page.locator('#museum-map-status')).toHaveText('');

    // MapLibre came as the lazy chunk, and its worker is a same-origin module URL, never blob: (A§15.6).
    expect(requests.filter((u) => MAP_CHUNK.test(u)).length, 'the map chunk and the worker').toBeGreaterThanOrEqual(2);
    expect(workers.length, 'a worker started').toBeGreaterThan(0);
    for (const url of workers) {
      expect(url).not.toMatch(/^blob:/);
      expect(url).toMatch(new RegExp(`^${origin}/assets/maplibre-gl-worker-[^/]+\\.js$`));
    }

    // The pointer and the archive's header and tiles: media.<domain>/tiles/ answered, with a 206 for a Range.
    expect(tiles.map((t) => new URL(t.url).pathname)).toContain('/tiles/current.json');
    expect(
      tiles.some((t) => t.status === 206),
      `a 206 among ${JSON.stringify(tiles.map((t) => t.status))}`,
    ).toBe(true);
    expect(tiles.every((t) => t.status === 200 || t.status === 206)).toBe(true);

    // Not blank: the basemap and the markers give more than one colour.
    expect(await colourCount(page)).toBeGreaterThan(2);

    // The attribution is our own plain text, never the archive's HTML.
    await expect(page.locator('#museum-map .maplibregl-ctrl-attrib')).toContainText(
      '© OpenStreetMap contributors · Protomaps',
    );
    expect(await page.locator('#museum-map .maplibregl-ctrl-attrib a').count()).toBe(0);
  });
}

// ---- P3i: the museum view, the tap tolerance, the card, the legend and the marker colours ----------------------------

const TOKEN_JS = `(name) => {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const h = v.length === 4 ? '#' + [...v.slice(1)].map((c) => c + c).join('') : v;
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
}`;

/** A design token's colour as [r, g, b]. */
const token = (page: Page, name: string) =>
  page.evaluate(`(${TOKEN_JS})(${JSON.stringify(name)})`) as Promise<number[]>;

const near = (got: readonly number[], want: readonly number[], what: string) => {
  for (let i = 0; i < 3; i++)
    expect(Math.abs((got[i] ?? 0) - (want[i] ?? 0)), `${what}: ${got} vs ${want}`).toBeLessThanOrEqual(2);
};

/** The canvas pixel (device px) under the given CSS position, read inside a render frame. */
const canvasPixel = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([px, py]) =>
      new Promise<number[]>((resolve, reject) => {
        const map = (document.getElementById('museum-map') as { mjkMap?: import('maplibre-gl').Map } | null)?.mjkMap;
        if (map === undefined) return reject(new Error('no map'));
        map.once('render', () => {
          const canvas = map.getCanvas();
          const scale = canvas.width / canvas.clientWidth;
          const copy = document.createElement('canvas');
          copy.width = canvas.width;
          copy.height = canvas.height;
          const ctx = copy.getContext('2d') as CanvasRenderingContext2D;
          ctx.drawImage(canvas, 0, 0);
          resolve([
            ...ctx.getImageData(Math.round((px as number) * scale), Math.round((py as number) * scale), 1, 1).data,
          ]);
        });
        map.triggerRepaint();
      }),
    [x, y],
  );

/** The card's, the canvas's and the marker's boxes in viewport CSS px. */
const geometry = (page: Page, lon: number, lat: number) =>
  page.evaluate(
    ([lo, la]) => {
      const map = (document.getElementById('museum-map') as unknown as { mjkMap: import('maplibre-gl').Map }).mjkMap;
      const c = map.getCanvas().getBoundingClientRect();
      const k = document.getElementById('museum-map-card')?.getBoundingClientRect();
      const p = map.project([lo as number, la as number]);
      return {
        canvas: { left: c.left, top: c.top, right: c.right, bottom: c.bottom },
        card: k === undefined ? null : { left: k.left, top: k.top, right: k.right, bottom: k.bottom },
        marker: { x: c.left + p.x, y: c.top + p.y },
        zoom: map.getZoom(),
        cardFocused: document.activeElement === document.getElementById('museum-map-card'),
      };
    },
    [lon, lat],
  );

/** Two frames: time for a click's state change to render. */
const settle = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

/** Moves the view (zoom 15) so that `p`'s marker lies under the centre of `selector`, and checks that it does. */
async function markerUnder(page: Page, p: Point, selector: string): Promise<void> {
  await jumpTo(page, p.lon, p.lat, 15);
  const [lon, lat, x, y] = await page.evaluate((sel) => {
    const map = (document.getElementById('museum-map') as unknown as { mjkMap: import('maplibre-gl').Map }).mjkMap;
    const c = map.getCanvas().getBoundingClientRect();
    const r = (document.querySelector(sel) as Element).getBoundingClientRect();
    const hx = r.left + r.width / 2 - c.left;
    const hy = r.top + r.height / 2 - c.top;
    // The marker is at the centre now: centre the view on the point as far beyond the centre as the target is before it.
    const mid = map.project(map.getCenter());
    const at = map.unproject([2 * mid.x - hx, 2 * mid.y - hy]);
    return [at.lng, at.lat, hx, hy];
  }, selector);
  await jumpTo(page, lon as number, lat as number, 15);
  const me = (await rendered(page)).find((f) => f.id === p.slug);
  expect(me, `${p.slug} is drawn`).toBeDefined();
  expect(
    Math.hypot((me?.x ?? 0) - (x as number), (me?.y ?? 0) - (y as number)),
    `a marker under ${selector}`,
  ).toBeLessThan(4);
}

for (const locale of LOCALES) {
  for (const size of [PHONE, LAPTOP]) {
    test(`${locale} ${size.width}: ?museum= opens the map on the museum at zoom 13 with its card, marker clear of it`, async ({
      page,
      request,
    }) => {
      await page.setViewportSize(size);
      const all = await mapPoints(request);
      const museum = all.find((p) => p.name_en !== null && p.name_en !== p.name) ?? (all[0] as (typeof all)[number]);
      await openMap(page, mapPath(locale, `?museum=${museum.slug}`));
      const card = page.locator('#museum-map-card');
      await expect(card).toBeVisible();
      const shown = locale === 'en' ? (museum.name_en ?? museum.name) : museum.name;
      await expect(card.getByRole('heading', { level: 3 })).toHaveText(shown);
      await expect(card).not.toBeFocused();
      // No focus move, so the status line announces the card.
      const status = page.locator('#museum-map-status');
      await expect(status).toHaveText((messages(locale).map_card_announce as string).replace('{name}', shown));
      // The marker is panned above the card once the card is on screen.
      await expect
        .poll(async () => {
          const g = await geometry(page, museum.lon, museum.lat);
          const k = g.card;
          if (k === null) return 'no card';
          const inCanvas =
            g.marker.x > g.canvas.left &&
            g.marker.x < g.canvas.right &&
            g.marker.y > g.canvas.top &&
            g.marker.y < g.canvas.bottom;
          const clear = g.marker.y < k.top || g.marker.x < k.left || g.marker.x > k.right;
          return inCanvas && clear ? 'ok' : JSON.stringify(g);
        })
        .toBe('ok');
      const g = await geometry(page, museum.lon, museum.lat);
      expect(Math.abs(g.zoom - 13), 'zoom 13').toBeLessThanOrEqual(0.01);
      expect(g.cardFocused).toBe(false);
      if (size === PHONE) expect(g.marker.y, 'above the card on a phone').toBeLessThan((g.card as { top: number }).top);
      await page.locator('#museum-map-card-close').click();
      await expect(status).toHaveText('');
    });
  }
}

test('"Bekijk op de kaart" on a museum page opens the map on that museum', async ({ page, request }) => {
  const [museum] = (await mapPoints(request)).filter((p) => p.name_en !== null);
  if (museum === undefined) throw new Error('no museum');
  for (const locale of LOCALES) {
    await page.goto(museumPath(locale, museum.slug));
    await page.getByRole('link', { name: messages(locale).museum_on_map as string }).click();
    await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === mapPath(locale, `?museum=${museum.slug}`));
    await expect(page.locator('#museum-map')).toHaveAttribute('data-map-state', 'ready', { timeout: 30_000 });
    await expect(page.locator('#museum-map-card').getByRole('heading', { level: 3 })).toHaveText(
      locale === 'en' ? (museum.name_en as string) : museum.name,
    );
  }
});

test('?museum= with an unknown slug gives the national view and no card', async ({ page }) => {
  await openMap(page, mapPath('nl', '?museum=bestaat-niet'));
  const view = await page.evaluate(() => {
    const b = (
      document.getElementById('museum-map') as unknown as { mjkMap: import('maplibre-gl').Map }
    ).mjkMap.getBounds();
    return { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
  });
  expect(view.west).toBeLessThanOrEqual(3.2);
  expect(view.east).toBeGreaterThanOrEqual(7.3);
  expect(view.south).toBeLessThanOrEqual(50.7);
  expect(view.north).toBeGreaterThanOrEqual(53.7);
  await expect(page.locator('#museum-map-card')).toHaveCount(0);
  await expect(page.locator('#museum-map-status')).toHaveText('');
});

test('a tap within 22 px of a marker opens its card, one 30 px away opens nothing', async ({ page, request }) => {
  const all = await mapPoints(request);
  await openMap(page, mapPath('nl'));
  const museum = await findIsolated(page, all, () => true);
  await page.locator('#museum-map').scrollIntoViewIfNeeded();
  const box = await page.locator('#museum-map canvas').boundingBox();
  const target = (await rendered(page)).find((f) => f.id === museum.slug);
  if (box === null || target === undefined) throw new Error('no marker');
  // The map is centred on the marker: 30 px to its right is inside the canvas and clear of the controls.
  await page.mouse.click(box.x + target.x + 30, box.y + target.y);
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  await expect(page.locator('#museum-map-card')).toHaveCount(0);
  await page.mouse.click(box.x + target.x + 20, box.y + target.y);
  await expect(page.locator('#museum-map-card')).toBeVisible();
});

for (const locale of LOCALES) {
  test(`${locale}: the card sits in the map's bottom edge, stays on a tap inside it, closes by button and Escape`, async ({
    page,
    request,
  }) => {
    const all = await mapPoints(request);
    await openMap(page, mapPath(locale));
    const museum = await findIsolated(page, all, () => true);
    await page.locator('#museum-map').scrollIntoViewIfNeeded();
    const canvas = page.locator('#museum-map canvas');
    const target = (await rendered(page)).find((f) => f.id === museum.slug);
    const box = await canvas.boundingBox();
    if (box === null || target === undefined) throw new Error('no marker');
    const card = page.locator('#museum-map-card');
    const open = async () => {
      await page.mouse.click(box.x + target.x, box.y + target.y);
      await expect(card).toBeVisible();
      await expect(card).toBeFocused();
    };
    await open();

    const k = await card.boundingBox();
    if (k === null) throw new Error('no card box');
    expect(k.x, 'inside on the left').toBeGreaterThanOrEqual(box.x);
    expect(k.x + k.width, 'inside on the right').toBeLessThanOrEqual(box.x + box.width + 0.5);
    expect(k.y, 'inside on top').toBeGreaterThanOrEqual(box.y);
    const gap = box.y + box.height - (k.y + k.height);
    expect(gap, `the card's bottom is ${gap}px from the canvas's`).toBeGreaterThanOrEqual(-0.5);
    expect(gap).toBeLessThanOrEqual(16);
    await expect(card.locator('a.map-card__view')).toHaveAttribute('href', museumPath(locale, museum.slug));

    // A tap on the card's own text and on a zoom button never selects the marker beneath them: another museum's
    // marker is moved under each first, so a tap that fell through to the map would open that museum's card.
    const heading = card.getByRole('heading', { level: 3 });
    const name = await heading.textContent();
    const other = await findIsolated(page, all, (p) => p.slug !== museum.slug);
    await markerUnder(page, other, '#museum-map-card h3');
    await heading.click();
    await settle(page);
    await expect(heading).toHaveText(name ?? '');
    await markerUnder(page, other, '#museum-map .maplibregl-ctrl-zoom-in');
    await page.locator('#museum-map .maplibregl-ctrl-zoom-in').click();
    await settle(page);
    await expect(heading).toHaveText(name ?? '');

    const canvasFocused = () =>
      page.evaluate(
        () =>
          document.activeElement ===
          (
            document.getElementById('museum-map') as unknown as { mjkMap: import('maplibre-gl').Map }
          ).mjkMap.getCanvas(),
      );
    // The zoom moved the map under the marker: jump back to it before the next tap.
    await jumpTo(page, museum.lon, museum.lat, 15);
    await page.locator('#museum-map-card-close').click();
    await expect(card).toHaveCount(0);
    expect(await canvasFocused(), 'Close focuses the map').toBe(true);

    await open();
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    expect(await canvasFocused(), 'Escape focuses the map').toBe(true);
  });

  test(`${locale}: the legend is shown with its five words in order`, async ({ page }) => {
    const msg = messages(locale);
    await openMap(page, mapPath(locale));
    const legend = page.locator('#museum-map-legend');
    await expect(legend).toBeVisible();
    await expect(legend).toHaveAttribute('role', 'group');
    await expect(legend).toHaveAttribute('aria-label', msg.map_legend as string);
    const words = ['map_legend_mk', 'map_legend_other', 'marks_visited', 'page_wishlist', 'map_legend_cluster'];
    const items = legend.locator('li');
    await expect(items).toHaveCount(5);
    for (const [i, key] of words.entries()) await expect(items.nth(i)).toContainText(msg[key] as string);
  });
}

test('the markers and the legend use the map tokens', async ({ page, request }) => {
  const all = await mapPoints(request);
  await openMap(page, mapPath('nl'));

  // (c) each legend swatch's fill is its token.
  for (const name of ['mk', 'other', 'visited', 'wishlist', 'cluster']) {
    const fill = await page.locator(`svg.map-legend__swatch--${name}`).evaluate((el) => getComputedStyle(el).fill);
    const got = (fill.match(/\d+/g) ?? []).slice(0, 3).map(Number);
    near(got, await token(page, `--color-map-${name}`), `legend swatch ${name}`);
  }

  // (b) the visited square's centre pixel.
  const visited = await page.evaluate(() => {
    const map = (document.getElementById('museum-map') as unknown as { mjkMap: import('maplibre-gl').Map }).mjkMap;
    const img = map.getImage('museum-visited');
    if (img === undefined) throw new Error('no image');
    const { width, height, data } = img.data as { width: number; height: number; data: Uint8Array | Uint8ClampedArray };
    const at = ((height >> 1) * width + (width >> 1)) * 4;
    return [data[at] ?? -1, data[at + 1] ?? -1, data[at + 2] ?? -1];
  });
  near(visited, await token(page, '--color-map-visited'), 'the visited square');

  // (a) the Museumkaart diamond on the canvas.
  const museum = await findIsolated(page, all, (p) => p.museumkaart_status === 'participating');
  const at = (await rendered(page)).find((f) => f.id === museum.slug);
  if (at === undefined) throw new Error('no marker');
  near(await canvasPixel(page, at.x, at.y), await token(page, '--color-map-mk'), 'the Museumkaart diamond');
});

test('the list, search and museum pages never load MapLibre or the tiles', async ({ page, request }) => {
  const list = (await (await request.get('/api/v1/museums?limit=1')).json()) as { items: { slug: string }[] };
  const slug = list.items[0]?.slug ?? '';
  for (const path of ['/musea', '/en/museums', `/musea/${slug}`, '/zoeken?q=museum', '/']) {
    const requests: string[] = [];
    const onRequest = (req: { url(): string }) => requests.push(req.url());
    page.on('request', onRequest);
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    page.off('request', onRequest);
    expect(requests.length, path).toBeGreaterThan(1);
    expect(
      requests.filter((u) => /maplibre|pmtiles/i.test(u) || MAP_CHUNK.test(u) || new URL(u).host.startsWith('media.')),
      `${path} requests the map`,
    ).toEqual([]);
  }
});
