import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MapCard, MapLegend } from '../src/components/map/MuseumMap.tsx';
import { RouterProvider } from '../src/lib/router.tsx';
import type { Locale } from '../src/lib/routes.ts';
import { setLocale } from '../src/paraglide/runtime.js';

// P3i WP2: the map's overlay card and legend (server-rendered markup here; the map itself is e2e), and the rule
// that nothing under the map code builds HTML (invariant 5).

function html(node: React.ReactNode, locale: Locale = 'nl'): string {
  setLocale(locale, { reload: false });
  return renderToStaticMarkup(<RouterProvider initialPath="/">{node}</RouterProvider>);
}

describe('MapLegend', () => {
  const markup = html(<MapLegend />);

  it('is a labelled group with the five words in order, each with its swatch class', () => {
    expect(markup).toContain('id="museum-map-legend"');
    expect(markup).toContain('role="group"');
    expect(markup).toContain('aria-label="Legenda"');
    const items = [
      ...markup.matchAll(/<li><svg class="map-legend__swatch map-legend__swatch--(\w+)"[^>]*>.*?<\/svg>([^<]*)<\/li>/g),
    ];
    expect(items.map((i) => [i[1], i[2]])).toEqual([
      ['mk', 'Museumkaart'],
      ['other', 'Ander museum'],
      ['visited', 'Bezocht'],
      ['wishlist', 'Verlanglijst'],
      ['cluster', 'Groep musea'],
    ]);
    expect(markup.match(/aria-hidden="true"/g)).toHaveLength(5);
  });

  it('shows the cluster swatch with a number, and in English too', () => {
    expect(markup).toContain('<text x="12" y="16.5" text-anchor="middle">9</text>');
    const en = html(<MapLegend />, 'en');
    expect(en).toContain('aria-label="Legend"');
    expect(en).toContain('Group of museums');
  });

  it('sets no colour inline: no style attribute, no fill or stroke attribute', () => {
    expect(markup).not.toMatch(/style=/);
    expect(markup).not.toMatch(/\s(fill|stroke)=/);
  });
});

describe('MapCard', () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const markup = html(
    <MapCard museum={{ slug: 'a-museum', name: hostile, status: 'participating' }} locale="nl" onClose={() => {}} />,
  );

  it('renders a hostile name as escaped text', () => {
    expect(markup).toContain('<h3>&lt;img src=x onerror=alert(1)&gt;</h3>');
    expect(markup).not.toContain('<img');
    expect(markup).not.toMatch(/style=/);
  });

  it('has the close button with its label and icon, the status and the link to the museum page', () => {
    expect(markup).toContain('id="museum-map-card"');
    expect(markup).toContain('tabindex="-1"');
    expect(markup).toMatch(
      /<button id="museum-map-card-close" type="button" class="map-card__close" aria-label="Sluiten"><svg/,
    );
    expect(markup).toContain('Museumkaart geldig');
    expect(markup).toMatch(/<a href="\/musea\/a-museum" class="button map-card__view">Bekijk het museum<\/a>/);
  });
});

describe('the map code builds no HTML (invariant 5)', () => {
  const sink = /setHTML|setDOMContent|Popup|innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML/;

  function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : [],
    );
  }

  it('finds no HTML sink in the map, the map library glue or near me', () => {
    const root = new URL('../src/', import.meta.url).pathname;
    const found = ['components/map', 'lib/map', 'components/near-me'].flatMap((d) => files(join(root, d)));
    expect(found.length).toBeGreaterThan(5);
    const offenders = found.filter((f) => sink.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});

describe('the legend swatches in styles.css', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

  it.each(['mk', 'other', 'visited', 'wishlist', 'cluster'])('%s is filled with its own map token', (name) => {
    const rule = css.match(new RegExp(`\\.map-legend__swatch--${name}\\s*\\{([^}]*)\\}`));
    expect(rule?.[1]).toMatch(new RegExp(`fill:\\s*var\\(--color-map-${name}\\)`));
  });
});
