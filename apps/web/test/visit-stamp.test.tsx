import { CATEGORIES } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { turnOf, VisitStamp } from '../src/components/passport/VisitStamp.tsx';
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
