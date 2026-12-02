import { readFileSync } from 'node:fs';
import { RETENTION, type RetentionUnit } from '@mjk/contracts';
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

  it('has a contents link to every section', () => {
    const nav = html.match(/<nav aria-label="[^"]*" class="legal-contents">.*?<\/nav>/)?.[0] ?? '';
    for (const id of anchors) expect(nav, id).toContain(`<a href="#${id}">`);
    expect(nav.match(/<a /g)?.length).toBe(anchors.length);
  });

  it('shows the concept line, the version date, the controller and the address', () => {
    expect(html).toContain(CONCEPT[locale]);
    expect(html).toContain('2026-12-02');
    expect(html).toContain('Test Beheerder');
    expect(html).toContain('href="mailto:info@mjk.test"');
  });

  it('carries no style, style element or inline script', () => {
    expect(html).not.toContain('style=');
    expect(html).not.toContain('<style');
    expect(html).not.toContain('<script');
  });
});

/** The unit words of a period as the messages spell them, singular and plural. */
const UNIT: Record<'nl' | 'en', Record<RetentionUnit, [string, string]>> = {
  nl: { hour: ['uur', 'uur'], day: ['dag', 'dagen'], month: ['maand', 'maanden'], year: ['jaar', 'jaar'] },
  en: { hour: ['hour', 'hours'], day: ['day', 'days'], month: ['month', 'months'], year: ['year', 'years'] },
};

describe.each([
  ['/privacy', 'nl'],
  ['/en/privacy', 'en'],
] as const)('%s retention and cookies', (path, locale) => {
  const html = render(path);

  it('names Cloudflare before Lettermint in the recipients section', () => {
    const section = html.match(/<section id="recipients".*?<\/section>/)?.[0] ?? '';
    expect(section.indexOf('Cloudflare')).toBeGreaterThan(-1);
    expect(section.indexOf('Cloudflare')).toBeLessThan(section.indexOf('Lettermint'));
  });

  it('has one table row per RETENTION entry, each with its period’s number and unit', () => {
    const ids = Object.keys(RETENTION);
    expect(html.match(/<tr id="retention-/g)?.length).toBe(ids.length);
    for (const [id, r] of Object.entries(RETENTION)) {
      if (r.period === null) continue;
      const row = html.match(new RegExp(`<tr id="retention-${id}">.*?</tr>`))?.[0] ?? '';
      const word = UNIT[locale][r.period.unit][r.period.n === 1 ? 0 : 1];
      expect(row, id).toContain(`${r.period.n} ${word}`);
    }
  });

  it('names the cookie and both localStorage keys', () => {
    for (const k of ['__Host-mjk_sid', 'mjk-member', 'mjk-hide-ratings']) expect(html).toContain(k);
  });

  it('names the opt-in public net saving (P3h): off by default, the net only, and what it can give away', () => {
    const section = html.match(/<section id="purposes".*?<\/section>/)?.[0] ?? '';
    const words = {
      nl: [
        'netto besparing',
        'standaard uit',
        'ook je bezoekenlijst openbaar',
        'boven nul',
        '24 uur',
        'kaart tot 19 jaar',
      ],
      en: ['net saving', 'off by default', 'visit list is public too', 'above zero', '24 hours', 'under-19 card'],
    }[locale];
    for (const w of words) expect(section, w).toContain(w);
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

describe.each([
  ['/over', 'nl'],
  ['/en/about', 'en'],
] as const)('%s', (path, locale) => {
  const html = render(path);

  it('has its four sections and the concept line', () => {
    for (const id of ['what', 'not-affiliated', 'passport', 'sources']) {
      expect(html, id).toContain(`<section id="${id}" aria-labelledby="h-${id}"><h2 id="h-${id}">`);
    }
    expect(html.match(/<section /g)?.length).toBe(4);
    expect(html).toContain(CONCEPT[locale]);
  });

  it('names every source and licence', () => {
    for (const w of [
      'Wikidata',
      'CC0',
      'Musea in Nederland',
      'Public Domain Mark',
      'Wikimedia Commons',
      'CBS',
      'PDOK',
      'CC BY 4.0',
      'OpenStreetMap',
      'ODbL',
      'Protomaps',
      'Atkinson Hyperlegible Next',
      'SIL Open Font License',
    ]) {
      expect(html, w).toContain(w);
    }
    expect(html).toContain('href="https://creativecommons.org/licenses/by/4.0/"');
  });
});
