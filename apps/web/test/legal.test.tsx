import { readFileSync } from 'node:fs';
import { RETENTION } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.tsx';
import { createQueryClient } from '../src/lib/api.ts';
import { routeOf } from '../src/lib/routes.ts';
import { setLocale } from '../src/paraglide/runtime.js';

function render(path: string): string {
  const resolved = routeOf(path);
  if (resolved.kind !== 'route') throw new Error('not a route');
  setLocale(resolved.route.locale, { reload: false });
  return renderToStaticMarkup(
    <App
      path={path}
      queryClient={createQueryClient()}
      config={{
        brand: 'Testmerk',
        controller: 'Test Beheerder',
        contactEmail: 'info@mjk.test',
        media: 'https://media.mjk.test',
      }}
    />,
  );
}

const PRIVACY = [
  'controller',
  'purposes',
  'recipients',
  'transfers',
  'retention',
  'rights',
  'deletion',
  'lost-mailbox',
  'complaint',
  'cookies',
  'age',
  'changes',
];
const TERMS = ['about', 'account', 'content', 'photos', 'licence', 'moderation', 'notices', 'consequences', 'changes'];
const CONCEPT = { nl: 'Concept: deze tekst is nog niet definitief', en: 'Draft: this text is not final yet' };

const CASES: [string, string[], 'nl' | 'en'][] = [
  ['/privacy', PRIVACY, 'nl'],
  ['/en/privacy', PRIVACY, 'en'],
  ['/voorwaarden', TERMS, 'nl'],
  ['/en/terms', TERMS, 'en'],
];

describe.each(CASES)('%s', (path, anchors, locale) => {
  const html = render(path);

  it('has every section with an h2, in order', () => {
    let at = -1;
    for (const id of anchors) {
      const i = html.indexOf(`<section id="${id}" aria-labelledby="h-${id}"><h2 id="h-${id}">`);
      expect(i, id).toBeGreaterThan(at);
      at = i;
    }
    expect(html.match(/<section /g)?.length).toBe(anchors.length);
  });

  it('shows the concept line, the version date, the controller and the address', () => {
    expect(html).toContain(CONCEPT[locale]);
    expect(html).toContain('2026-12-01');
    expect(html).toContain('Test Beheerder');
    expect(html).toContain('href="mailto:info@mjk.test"');
  });

  it('carries no style, style element or inline script', () => {
    expect(html).not.toContain('style=');
    expect(html).not.toContain('<style');
    expect(html).not.toContain('<script');
  });
});

describe.each(['/privacy', '/en/privacy'])('%s retention and cookies', (path) => {
  const html = render(path);

  it('names Cloudflare before Lettermint', () => {
    expect(html.indexOf('Cloudflare')).toBeGreaterThan(-1);
    expect(html.indexOf('Cloudflare')).toBeLessThan(html.indexOf('Lettermint'));
  });

  it('has one table row per RETENTION entry, with the purge period', () => {
    const ids = Object.keys(RETENTION);
    expect(html.match(/<tr id="retention-/g)?.length).toBe(ids.length);
    const row = html.match(/<tr id="retention-content_ip_log">.*?<\/tr>/)?.[0] ?? '';
    expect(row).toContain(`>${RETENTION.content_ip_log.period.n} `);
  });

  it('names the cookie and both localStorage keys', () => {
    for (const k of ['__Host-mjk_sid', 'mjk-member', 'mjk-hide-ratings']) expect(html).toContain(k);
  });
});

describe('legal sources', () => {
  it('choose no message by a computed key', () => {
    for (const f of ['Privacy', 'Terms', 'Section']) {
      const src = readFileSync(new URL(`../src/routes/legal/${f}.tsx`, import.meta.url), 'utf8');
      expect(src).not.toMatch(/\bm\[/);
    }
  });
});
