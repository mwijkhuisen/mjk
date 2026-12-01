import { readFileSync } from 'node:fs';
import { CATEGORIES, DOT_RADIUS, PROVINCE_CODES, projectNl, RING_RADIUS } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CategoryTile } from '../src/components/museum/CategoryTile.tsx';
import {
  MuseumThumb,
  PlaceGraphic,
  ProvinceOutlines,
  placeOf,
  provinceRef,
} from '../src/components/museum/PlaceGraphic.tsx';
import { PROVINCE_BOXES } from '../src/lib/provinces/boxes.ts';
import { PROVINCE_PATHS } from '../src/lib/provinces/outlines.ts';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const svgOf = (c: string) =>
  readFileSync(new URL(`../../../docs/design/assets/categories/${c}.svg`, import.meta.url), 'utf8');
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const noStyle = (html: string) => {
  expect(html).not.toContain('style=');
  expect(html).not.toContain('<style');
};

describe('CategoryTile', () => {
  it.each(CATEGORIES)('%s draws the file of docs/design/assets/categories', (c) => {
    const html = renderToStaticMarkup(<CategoryTile category={c} />);
    const file = svgOf(c);
    expect(html.match(/<path /g)).toHaveLength(1);
    expect(attr(html.match(/<path [^>]*>/)?.[0] ?? '', 'd')).toBe(attr(file.match(/<path [^>]*>/)?.[0] ?? '', 'd'));
    const rect = html.match(/<rect [^>]*>/)?.[0] ?? '';
    const fileRect = file.match(/<rect [^>]*>/)?.[0] ?? '';
    for (const name of ['x', 'y', 'width', 'height', 'rx', 'fill', 'fill-opacity', 'transform']) {
      expect(attr(rect, name)).toBe(attr(fileRect, name));
    }
    expect(html).toContain(`class="thumb ink--${c}"`);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('viewBox="0 0 120 90"');
    noStyle(html);
  });

  it('maps each ink class to its token', () => {
    const tokens = {
      art: 'red',
      history: 'ochre',
      natural_history: 'plum',
      science_technology: 'teal',
      ethnology: 'violet',
      other: 'blue',
    };
    for (const [c, t] of Object.entries(tokens)) {
      expect(css).toMatch(new RegExp(`\\.ink--${c} \\{\\s*color: var\\(--color-ink-${t}\\);`));
    }
  });
});

describe('PlaceGraphic', () => {
  it.each([
    ['NL-GR', 53.22, 6.57],
    ['NL-ZE', 51.5, 3.6],
  ] as const)('%s', (province, lat, lon) => {
    const [x, y] = projectNl(lat, lon).map(Math.round) as [number, number];
    const html = renderToStaticMarkup(<PlaceGraphic province={province} x={x} y={y} />);
    const [bx, by, side] = PROVINCE_BOXES[province];
    expect(html).toContain(`viewBox="${bx} ${by} ${side} ${side}"`);
    const uses = html.match(/<use [^>]*>/g) ?? [];
    expect(uses).toHaveLength(12);
    expect(html.match(/place__own/g)).toHaveLength(1);
    expect(uses.at(-1)).toContain('place__own');
    expect(uses.at(-1)).toContain(`href="#${provinceRef(province)}"`);
    expect(html).toContain(
      `<circle class="place__ring" cx="${x}" cy="${y}" r="${Math.round(RING_RADIUS * side * 10) / 10}"`,
    );
    expect(html).toContain(
      `<circle class="place__dot" cx="${x}" cy="${y}" r="${Math.round(DOT_RADIUS * side * 10) / 10}"`,
    );
    noStyle(html);
  });
});

describe('ProvinceOutlines', () => {
  it('has the twelve bare paths', () => {
    const html = renderToStaticMarkup(<ProvinceOutlines />);
    const paths = html.match(/<path [^>]*>/g) ?? [];
    expect(paths).toHaveLength(12);
    for (const code of PROVINCE_CODES) {
      const p = paths.find((t) => t.includes(`id="${provinceRef(code)}"`));
      expect(p).toBeDefined();
      expect(attr(p ?? '', 'd')).toBe(PROVINCE_PATHS[code]);
      expect(p).toContain('vector-effect="non-scaling-stroke"');
      expect(p).not.toMatch(/\s(fill|stroke)=/);
    }
    noStyle(html);
  });
});

describe('MuseumThumb', () => {
  const base = { categories: ['history' as const], province_code: 'NL-GR' as const, lat: 53.22, lon: 6.57 };
  it('draws the place for a normal museum', () => {
    expect(placeOf(base)).not.toBeNull();
    const html = renderToStaticMarkup(<MuseumThumb museum={base} />);
    expect(html).toContain('thumb place');
    noStyle(html);
  });
  it.each([
    ['no province', { ...base, province_code: null }],
    ['no lat', { ...base, lat: null }],
    ['no lon', { ...base, lon: null }],
    ['a point outside its province box', { ...base, province_code: 'NL-LI' as const }],
  ])('%s falls back to the first category tile', (_n, m) => {
    const html = renderToStaticMarkup(<MuseumThumb museum={m} />);
    expect(html).toContain('thumb ink--history');
    expect(html).not.toContain('place');
  });
  it('uses the other tile without categories', () => {
    expect(renderToStaticMarkup(<MuseumThumb museum={{ ...base, categories: [], lat: null }} />)).toContain(
      'thumb ink--other',
    );
  });
});
