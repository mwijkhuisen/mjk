import { CATEGORIES } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BadgeSeal, BadgeSection } from '../src/components/passport/Badge.tsx';
import { LastStamps, type StampItem } from '../src/components/passport/LastStamps.tsx';
import { turnOf, VisitStamp } from '../src/components/passport/VisitStamp.tsx';
import { RouterProvider } from '../src/lib/router.tsx';
import { setLocale } from '../src/paraglide/runtime.js';

type Props = Parameters<typeof VisitStamp>[0];
const ID = '0b8a5d3e-1c2f-4a6b-9d7e-3f4a5b6c7d8e';
const stamp = (over: Partial<Props> = {}, locale: 'nl' | 'en' = 'nl') => {
  setLocale(locale, { reload: false });
  return renderToStaticMarkup(<VisitStamp id={ID} visitedOn="2026-11-14" province="NL-GE" category="art" {...over} />);
};
const uuid = (n: number) => {
  const h = ((n * 2654435761) >>> 0).toString(16).padStart(8, '0');
  return `${h}-${(n * 40503).toString(16).padStart(4, '0')}-4abc-8def-${(n * 7919 + 12345678901).toString(16).padStart(12, '0')}`;
};

describe('VisitStamp', () => {
  it('writes a dated stamp from the ISO string', () => {
    expect(stamp()).toContain('>14 NOV 2026<');
    expect(stamp({ visitedOn: '2026-03-03' })).toContain('>3 MRT 2026<');
    expect(stamp({ visitedOn: '2026-05-03' }, 'en')).toContain('>3 MAY 2026<');
  });

  it('says so when there is no date', () => {
    const nl = stamp({ visitedOn: null });
    expect(nl).toContain('visit-stamp__date--undated');
    expect(nl).toContain('>zonder datum<');
    expect(stamp({ visitedOn: null }, 'en')).toContain('>no date<');
    expect(stamp()).not.toContain('visit-stamp__date--undated');
  });

  it('names the province, or the country without one', () => {
    expect(stamp()).toContain('>GELDERLAND<');
    expect(stamp({ province: null })).toContain('>NEDERLAND<');
    expect(stamp({ province: null }, 'en')).toContain('>NETHERLANDS<');
  });

  it.each(CATEGORIES)('colours the %s stamp with its ink class', (category) => {
    expect(stamp({ category })).toContain(`class="visit-stamp ink--${category}"`);
  });

  it('turns by the id, within 7 degrees and never flat', () => {
    expect(stamp()).toContain(`transform="rotate(${turnOf(ID)} 50 50)"`);
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const t = turnOf(uuid(i));
      seen.add(t);
      expect(Number.isInteger(t)).toBe(true);
      expect(Math.abs(t)).toBeGreaterThanOrEqual(1);
      expect(Math.abs(t)).toBeLessThanOrEqual(7);
      expect(turnOf(uuid(i))).toBe(t);
    }
    expect(seen.size).toBeGreaterThan(8);
  });

  it('points the text at an arc that exists, one id per stamp', () => {
    const html = stamp();
    const href = html.match(/<textPath href="#([^"]+)"/)?.[1] ?? '';
    expect(href).not.toBe('');
    expect(html).toContain(`<path id="${href}"`);
    setLocale('nl', { reload: false });
    const two = renderToStaticMarkup(
      <>
        <VisitStamp id={ID} visitedOn={null} province={null} category="art" />
        <VisitStamp id={ID} visitedOn={null} province={null} category="art" />
      </>,
    );
    const ids = [...two.matchAll(/<path id="([^"]+)"/g)].map((x) => x[1]);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('is decorative and carries no style', () => {
    const html = stamp();
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('focusable="false"');
    expect(html).not.toContain('style=');
    expect(html).not.toContain('<style');
  });
});

describe('VisitStamp month variant', () => {
  it('draws the month and no day for YYYY-MM', () => {
    expect(stamp({ visitedOn: '2026-03' })).toContain('>MRT 2026<');
    expect(stamp({ visitedOn: '2026-03' })).not.toMatch(/>\d+ MRT/);
    expect(stamp({ visitedOn: '2026-05' }, 'en')).toContain('>MAY 2026<');
  });
});

const item = (over: Partial<StampItem> = {}): StampItem => ({
  key: 'a',
  seed: 'a',
  visitedOn: '2026-11-14',
  museum: { slug: 'rijks', name: 'Rijksmuseum', name_en: null },
  province: 'NL-NH',
  category: 'art',
  ...over,
});
const last = (stamps: StampItem[], allHref?: string) => {
  setLocale('nl', { reload: false });
  return renderToStaticMarkup(
    <RouterProvider initialPath="/">
      <LastStamps stamps={stamps} locale="nl" allHref={allHref} />
    </RouterProvider>,
  );
};

describe('LastStamps', () => {
  it('renders names, a link only with a slug, the date text and the all link', () => {
    const html = last(
      [item(), item({ key: 'b', seed: 'b', museum: { slug: null, name: 'Weg', name_en: null }, visitedOn: null })],
      '/me/bezoeken',
    );
    expect(html).toContain('Laatste stempels');
    expect(html).toContain('>Rijksmuseum</a>');
    expect(html).toContain('Weg');
    expect(html).not.toContain('>Weg</a>');
    expect(html).toContain('14 november 2026');
    expect(html).toContain('href="/me/bezoeken"');
  });

  it('writes a month-only date as text and omits the all link by default', () => {
    const html = last([item({ visitedOn: '2026-03' })]);
    expect(html).toContain('maart 2026');
    expect(html).not.toContain('last-stamps__all');
    expect(html).not.toContain('style=');
  });

  it('renders nothing when empty', () => {
    expect(last([])).toBe('');
  });
});

describe('badge seal', () => {
  const render = (earned: boolean, badge: Parameters<typeof BadgeSeal>[0]['badge']) => {
    setLocale('nl', { reload: false });
    return renderToStaticMarkup(<BadgeSeal badge={{ ...badge, earned } as typeof badge} />);
  };
  const ms = { kind: 'milestone', n: 25, earned: true, toGo: 0 } as const;

  it('fills an earned seal and dashes an open one', () => {
    const earned = render(true, ms);
    expect(earned).toContain('badge-seal__shape');
    expect(earned).not.toContain('stroke-dasharray');
    const open = render(false, ms);
    expect(open).toContain('stroke-dasharray="6 5"');
    expect(open).not.toContain('badge-seal__ring');
  });

  it('is decorative, inked per badge and carries no style', () => {
    const html = render(true, ms);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('badge-ink--red');
    expect(html).not.toContain('style=');
    expect(render(true, { kind: 'province', code: 'NL-FL', earned: true, toGo: 0 })).toContain('badge-ink--teal');
    expect(render(true, { kind: 'all_provinces', earned: true, toGo: 0 })).toContain('badge-ink--violet');
    expect(render(true, { kind: 'milestone', n: 10, earned: true, toGo: 0 })).toContain('badge-ink--blue');
  });

  it('the section names the badge, its state and the list date', () => {
    setLocale('nl', { reload: false });
    const html = renderToStaticMarkup(
      <BadgeSection
        locale="nl"
        progress={{
          list: { published_on: '2026-11-01', n: 5, visited: 2, provinces: [{ code: 'NL-FL', n: 3, visited: 2 }] },
          all_time: 12,
          years: [],
        }}
      />,
    );
    expect(html).toContain('10 musea');
    expect(html).toContain('behaald');
    expect(html).toContain('nog 1');
    expect(html).toContain('november 2026');
  });
});
