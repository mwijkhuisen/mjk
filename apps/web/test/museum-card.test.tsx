import { MuseumListItem } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MuseumCard } from '../src/components/museum/MuseumCard.tsx';
import { RouterProvider } from '../src/lib/router.tsx';
import type { Locale } from '../src/lib/routes.ts';
import { setLocale } from '../src/paraglide/runtime.js';

const item = (over: Record<string, unknown> = {}) =>
  MuseumListItem.parse({
    id: '7b0d0c3e-5b2e-4f3a-8a53-0c2d5f9d1a11',
    slug: 'voorbeeld-museum',
    name: 'Voorbeeldmuseum',
    name_en: 'Example Museum',
    place: 'Haarlem',
    municipality_code: 'GM0392',
    municipality_name: 'Haarlem',
    province_code: 'NL-NH',
    lat: 52.38,
    lon: 4.63,
    categories: ['art', 'history'],
    museumkaart_status: 'participating',
    registered: true,
    closed_on: null,
    temp_closed: false,
    rating_count: 0,
    rating_mean: null,
    ...over,
  });

const card = (over: Record<string, unknown> = {}, heading: 2 | 3 = 2, locale: Locale = 'nl') => {
  setLocale(locale, { reload: false });
  const html = renderToStaticMarkup(
    <RouterProvider initialPath="/">
      <MuseumCard museum={item(over)} locale={locale} heading={heading} />
    </RouterProvider>,
  );
  expect(html).not.toContain('style=');
  expect(html).not.toContain('<style');
  return html;
};

describe('MuseumCard', () => {
  it('draws the place graphic with a province and coordinates, else the category tile', () => {
    expect(card()).toContain('thumb place');
    expect(card({ province_code: null })).toContain('thumb ink--art');
    expect(card({ lat: null, lon: null })).toContain('thumb ink--art');
  });

  it('shows the place with its province, the place alone, or that it is unknown', () => {
    expect(card()).toContain('Haarlem · Noord-Holland');
    expect(card({ province_code: null })).toContain('<span>Haarlem</span>');
    expect(card({ place: null })).toContain('Plaats niet bekend');
    expect(card({}, undefined, 'en')).toContain('Haarlem · North Holland');
  });

  it('is a pill only for a valid card; left and unknown are quiet lines with an icon and a word', () => {
    const ok = card();
    expect(ok).toContain('class="mk-pill"');
    expect(ok).toContain('Museumkaart geldig');
    const left = card({ museumkaart_status: 'left' });
    expect(left).toContain('mk-line mk-line--left');
    expect(left).not.toContain('mk-pill');
    const unknown = card({ museumkaart_status: 'unknown' });
    expect(unknown).toContain('mk-line mk-line--unknown');
    expect(unknown).not.toContain('mk-pill');
  });

  it('is an h2, or an h3 under a section heading', () => {
    expect(card()).toContain('<h2 class="museum-card__name">');
    expect(card({}, 3)).toContain('<h3 class="museum-card__name">');
  });

  it('shows the score as "van 5 · count", and nothing without a rating', () => {
    const rated = card({ rating_count: 21, rating_mean: 4.6 });
    expect(rated).toContain('<strong>4,6</strong>');
    expect(rated).toContain('van 5 · 21');
    expect(card()).not.toContain('card-score');
  });
});
