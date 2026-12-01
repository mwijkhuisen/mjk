import { expect, test } from './fixtures.ts';

// P3e: the icons, the share image and the two fonts are served immutable through the real Caddy.
const IMMUTABLE = /immutable/;

test('the icons, the share image and the fonts answer with an immutable cache', async ({ request }) => {
  const html = await (await request.get('/')).text();
  const hrefs = (re: RegExp) => [...html.matchAll(re)].map((m) => m[1] as string);
  const icons = hrefs(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/g);
  expect(icons).toHaveLength(4);
  const og = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1];
  expect(og, 'an og:image').toBeDefined();
  // The absolute URL is on the e2e domain: ask the stack for its path.
  const images = [...icons, new URL(og as string).pathname];
  const sheets = hrefs(/<link rel="stylesheet"[^>]*href="([^"]+)"/g);
  expect(sheets.length).toBeGreaterThan(0);

  for (const url of images) {
    const res = await request.get(url);
    expect(res.status(), url).toBe(200);
    expect(res.headers()['content-type'], url).toMatch(/^image\/(svg\+xml|png)/);
    expect(res.headers()['cache-control'], url).toMatch(IMMUTABLE);
  }

  const fonts = new Set<string>();
  for (const sheet of sheets) {
    const css = await (await request.get(sheet)).text();
    for (const m of css.matchAll(/url\(\s*["']?([^"')]+\.woff2)["']?\s*\)/g)) fonts.add(m[1] as string);
  }
  expect(fonts.size).toBe(2);
  for (const url of fonts) {
    const res = await request.get(url);
    expect(res.status(), url).toBe(200);
    expect(res.headers()['content-type'], url).toContain('font/woff2');
    expect(res.headers()['cache-control'], url).toMatch(IMMUTABLE);
  }
});
