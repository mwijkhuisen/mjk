import {
  MkList,
  type MuseumDetail,
  MuseumDetail as MuseumDetailSchema,
  type MuseumList,
  MuseumList as MuseumListSchema,
  PROVINCE_CODES,
  Provinces,
  type ReviewList,
  UserProfile,
} from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.tsx';
import { createQueryClient } from '../src/lib/api.ts';
import { apiPath, apiPathsOf, chipsOf, clearHref, type Route, routeOf } from '../src/lib/routes.ts';
import { setLocale } from '../src/paraglide/runtime.js';
import { REVIEW_ID, review, reviewList } from './review-fixture.ts';

const provinces = Provinces.parse({
  items: PROVINCE_CODES.map((code, i) => ({
    code,
    name_nl: `Provincie ${code}`,
    name_en: `Province ${code}`,
    museum_count: i + 1,
  })),
});
const mkList = MkList.parse({ list: { published_on: '2026-11-05', n: 512 } });

const item = (over: Record<string, unknown> = {}) => ({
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

const detail = (over: Record<string, unknown> = {}): MuseumDetail =>
  MuseumDetailSchema.parse({
    ...item(),
    description_nl: 'Een Nederlandse beschrijving.',
    description_en: null,
    street: 'Kerkstraat',
    house_number: '12',
    postcode: '2011 AB',
    website: 'https://example.org/',
    museumnl_url: 'https://www.museum.nl/nl/voorbeeld',
    mk_since: null,
    mk_until: null,
    mk_last_verified_at: null,
    admission_adult_cents: null,
    price_verified_at: null,
    photo_policy: 'unknown',
    temp_closed_until: null,
    image: null,
    mk_list: { published_on: '2026-11-05', n: 512, member: true },
    aspects: {
      collection: { mean: null, count: 0 },
      presentation: { mean: null, count: 0 },
      kid_friendly: { mean: null, count: 0 },
      accessibility: { mean: null, count: 0 },
      facilities: { mean: null, count: 0 },
      value_for_money: { mean: null, count: 0 },
    },
    ...over,
  });

const list = (): MuseumList =>
  MuseumListSchema.parse({
    items: [
      item(),
      item({ id: '7b0d0c3e-5b2e-4f3a-8a53-0c2d5f9d1a12', slug: 'tweede', name: 'Tweede', closed_on: '2026-03-01' }),
    ],
    next_cursor: 'abc123',
    prev_cursor: null,
    offset: 0,
    total: 2,
  });

/** The cache keys a route needs, seeded with fixtures (the same data on the server and in the browser). */
function seed(
  route: Route,
  museum: MuseumDetail,
  profile: unknown,
  userReviews: ReviewList,
  latest: ReviewList,
): Map<string, unknown> {
  const data = new Map<string, unknown>();
  for (const path of apiPathsOf(route)) {
    if (path === apiPath.provinces) data.set(path, provinces);
    else if (path === apiPath.mkList) data.set(path, mkList);
    else if (path.endsWith('/reviews?limit=2'))
      data.set(path, latest); // the museum page's two newest
    else if (path.endsWith('/reviews')) data.set(path, path.startsWith('/api/v1/users/') ? userReviews : reviewList());
    else if (path.startsWith('/api/v1/reviews/')) data.set(path, review());
    else if (path.startsWith('/api/v1/museums/')) data.set(path, museum);
    else if (path.startsWith('/api/v1/users/')) data.set(path, profile);
    else data.set(path, list());
  }
  return data;
}

function render(
  path: string,
  museum: MuseumDetail = detail(),
  profile: unknown = null,
  userReviews: ReviewList = reviewList([]),
  latest: ReviewList = reviewList(),
): string {
  const resolved = routeOf(path);
  if (resolved.kind !== 'route') throw new Error('not a route');
  setLocale(resolved.route.locale, { reload: false });
  const queryClient = createQueryClient();
  for (const [key, value] of seed(resolved.route, museum, profile, userReviews, latest))
    queryClient.setQueryData([key], value);
  return renderToStaticMarkup(
    <App
      path={path}
      queryClient={queryClient}
      config={{
        brand: 'Testmerk',
        controller: 'Test Beheerder',
        contactEmail: 'info@mjk.test',
        media: 'https://media.mjk.test',
      }}
    />,
  );
}

const PATHS = [
  '/',
  '/musea',
  '/musea/voorbeeld-museum',
  '/musea/voorbeeld-museum/reviews',
  `/reviews/${REVIEW_ID}`,
  '/provincie/noord-holland',
  '/zoeken',
  '/zoeken?q=haarlem',
  '/kaart',
  '/privacy',
  '/voorwaarden',
  '/contact',
  '/hoe-wij-reviews-controleren',
  '/paspoort',
  '/inloggen',
  '/account',
  `/melden?item=review:${REVIEW_ID}`,
  '/melden',
  '/bezwaar',
  '/bestaat-niet',
];
const EN_PATHS = [
  '/en/',
  '/en/museums',
  '/en/museums/voorbeeld-museum',
  '/en/museums/voorbeeld-museum/reviews',
  `/en/reviews/${REVIEW_ID}`,
  '/en/province/noord-holland',
  '/en/search',
  '/en/search?q=haarlem',
  '/en/map',
  '/en/privacy',
  '/en/terms',
  '/en/contact',
  '/en/how-we-check-reviews',
  '/en/passport',
  '/en/sign-in',
  '/en/account',
  `/en/report?item=review:${REVIEW_ID}`,
  '/en/report',
  '/en/appeal',
  '/en/does-not-exist',
];

describe.each([
  { locale: 'nl', paths: PATHS, other: '/en/', contact: '/contact', line: 'Niet verbonden aan de Museumvereniging' },
  {
    locale: 'en',
    paths: EN_PATHS,
    other: '/',
    contact: '/en/contact',
    line: 'Not affiliated with the Museumvereniging',
  },
])('every page in $locale', ({ paths, contact, line }) => {
  it.each(paths)('%s has the frame and no inline style', (path) => {
    const html = render(path);
    expect(html).not.toContain('style=');
    expect(html).toContain('<a class="skip-link" href="#main">');
    expect(html).toContain('<main id="main" tabindex="-1" class="page">');
    expect(html.match(/Testmerk/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain(line);
    expect(html).toMatch(/(garantie|without guarantee)\./);
    expect(html).toContain(`href="${contact}"`);
  });
});

describe('the other-language link', () => {
  it.each([
    ['/', '/en/', 'English', 'en'],
    ['/musea/voorbeeld-museum', '/en/museums/voorbeeld-museum', 'English', 'en'],
    ['/bestaat-niet', '/en/', 'English', 'en'],
    ['/en/', '/', 'Nederlands', 'nl'],
    ['/en/province/noord-holland', '/provincie/noord-holland', 'Nederlands', 'nl'],
    ['/en/does-not-exist', '/', 'Nederlands', 'nl'],
  ])('%s links to %s', (path, href, text, lang) => {
    const html = render(path);
    const anchor = `<a href="${href}" hrefLang="${lang}" lang="${lang}">`;
    expect(html.split(anchor)).toHaveLength(4); // the bar, the menu panel and the footer
    expect(html).toContain(text);
  });
});

describe('the museum page', () => {
  it('shows the name, address, status with list date and the categories (NL)', () => {
    const html = render('/musea/voorbeeld-museum');
    expect(html).toContain('<h1>Voorbeeldmuseum</h1>');
    expect(html).toContain('Kerkstraat 12');
    expect(html).toContain('2011 AB Haarlem');
    expect(html).toContain('class="mk-pill"');
    expect(html).toContain('Museumkaart geldig');
    expect(html).toContain('lijst november 2026');
    expect(html).toContain('Kunst, Geschiedenis');
    expect(html).toContain('Geregistreerd museum');
    expect(html).toContain('Een Nederlandse beschrijving.');
    expect(html).toContain('Noord-Holland');
    expect(html).toContain('href="https://example.org/" rel="noopener noreferrer"');
    expect(html).toContain('Bekijk op de kaart');
    expect(html).toContain('href="/kaart?museum=voorbeeld-museum"');
  });

  it('links the map in English and not for a museum without a point', () => {
    expect(render('/en/museums/voorbeeld-museum')).toContain('href="/en/map?museum=voorbeeld-museum"');
    expect(render('/musea/voorbeeld-museum', detail({ lat: null, lon: null }))).not.toContain('Bekijk op de kaart');
  });

  it('keeps the museum entry out of the map filter form action', () => {
    expect(render('/kaart?museum=voorbeeld-museum')).toContain('<form class="filters" action="/kaart" method="get">');
  });

  it('uses the English name, labels and the Dutch description as a fallback (EN)', () => {
    const html = render('/en/museums/voorbeeld-museum');
    expect(html).toContain('<h1>Example Museum</h1>');
    expect(html).toContain('Museumkaart valid');
    expect(html).toContain('list November 2026');
    expect(html).toContain('Art, History');
    expect(html).toContain('Een Nederlandse beschrijving.');
  });

  it('shows the closed and temporarily closed variants from the data, not the clock', () => {
    expect(render('/musea/voorbeeld-museum', detail({ closed_on: '2025-12-31' }))).toContain(
      'Gesloten per 31 december 2025',
    );
    expect(render('/musea/voorbeeld-museum', detail({ temp_closed: true, temp_closed_until: '2027-02-01' }))).toContain(
      'Tijdelijk gesloten tot 1 februari 2027',
    );
    expect(render('/musea/voorbeeld-museum', detail({ temp_closed: true }))).toContain(
      'Tijdelijk gesloten tot nader bericht',
    );
    expect(render('/en/museums/voorbeeld-museum', detail({ temp_closed: true }))).toContain(
      'Temporarily closed until further notice',
    );
    expect(render('/musea/voorbeeld-museum')).not.toContain('gesloten');
  });

  describe('the Commons image (ADR-0018)', () => {
    const KEY = 'ab'.repeat(16);
    const image = (over: Record<string, unknown> = {}) => ({
      public_key: KEY,
      widths: [640, 1280],
      width: 1920,
      height: 1280,
      licence: 'cc-by-sa-4.0',
      attribution: 'Jane Doe',
      file: 'Het Muzeum (1).jpg',
      ...over,
    });

    it('shows our own variants, the credit as text, the deed, the file page and the edit note (NL and EN)', () => {
      const nl = render('/musea/voorbeeld-museum', detail({ image: image() }));
      expect(nl).toContain(`<source type="image/avif" srcSet="https://media.mjk.test/p/${KEY}/640.avif 640w, `);
      expect(nl).toContain('<figcaption class="muted">Foto: Jane Doe · ');
      expect(nl).toContain(
        '<a href="https://creativecommons.org/licenses/by-sa/4.0/" rel="noopener noreferrer">CC BY-SA 4.0</a>',
      );
      expect(nl).toContain('href="https://commons.wikimedia.org/wiki/File:Het_Muzeum_(1).jpg"');
      expect(nl).toContain('bewerkt (verkleind)');
      const en = render('/en/museums/voorbeeld-museum', detail({ image: image() }));
      expect(en).toContain('Photo: Jane Doe');
      expect(en).toContain('File on Wikimedia Commons');
      expect(en).toContain('resized');
    });

    it('requests nothing from a Wikimedia host: no src or srcset names one', () => {
      const html = render('/musea/voorbeeld-museum', detail({ image: image() }));
      expect(html, 'no outline defs beside an image').not.toContain('class="province-defs"');
      const urls = [...html.matchAll(/(?:src|srcSet)="([^"]*)"/g)].map((x) => x[1] as string);
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.join(' ')).not.toMatch(/wikimedia|wikipedia/);
      expect(urls.join(' ')).toContain('https://media.mjk.test/p/');
    });

    it('escapes a hostile credit and shows a public-domain file with no credit', () => {
      const html = render(
        '/musea/voorbeeld-museum',
        detail({ image: image({ attribution: '<script>alert(1)</script><img src=x onerror=alert(2)>' }) }),
      );
      expect(html).toContain('Foto: &lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt;');
      expect(html).not.toMatch(/<script|<img src=x/);
      const pd = render('/musea/voorbeeld-museum', detail({ image: image({ licence: 'pd', attribution: null }) }));
      expect(pd).not.toContain('Foto:');
      expect(pd).toContain('Publiek domein');
    });

    it('shows no figure without an image', () => {
      expect(render('/musea/voorbeeld-museum')).not.toContain('<figure');
    });
  });

  it('shows an unknown value as a dash with its reason', () => {
    const html = render(
      '/musea/voorbeeld-museum',
      detail({ website: null, museumnl_url: null, street: null, house_number: null, postcode: null, place: null }),
    );
    expect(html).not.toContain('example.org');
    expect(html.match(/— <span class="muted">niet bekend in de open bronnen<\/span>/g)).toHaveLength(3);
    expect(render('/en/museums/voorbeeld-museum', detail({ website: null }))).toContain(
      '— <span class="muted">not known in the open sources</span>',
    );
  });

  it('shows the other statuses with their own word', () => {
    expect(render('/musea/voorbeeld-museum', detail({ museumkaart_status: 'left', mk_list: null }))).toContain(
      'mk-line--left',
    );
    const unknown = render('/musea/voorbeeld-museum', detail({ museumkaart_status: 'unknown', mk_list: null }));
    expect(unknown).toContain('Museumkaart onbekend');
    expect(unknown).not.toContain('lijst november');
  });

  it('escapes a hostile name', () => {
    const name = '</script><script>alert(1)</script>';
    const html = render('/musea/voorbeeld-museum', detail({ name, name_en: null }));
    expect(html).toContain('&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)');
    expect(html).not.toContain('</script><script>');
  });
});

describe('the museum page in the P3g order', () => {
  const KEY = 'cd'.repeat(16);
  const image = {
    public_key: KEY,
    widths: [640, 1280],
    width: 1920,
    height: 1280,
    licence: 'cc-by-sa-4.0',
    attribution: 'Jane Doe',
    file: 'Het Muzeum (1).jpg',
  };
  const second = review({ id: '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5c', body: 'Tweede review.' });
  const two = reviewList([review(), second], 'cursor-2');
  const full = (path = '/musea/voorbeeld-museum') =>
    render(
      path,
      detail({
        image,
        description_nl: 'Een kunstmuseum met een grote collectie.',
        description_en: 'An art museum with a large collection.',
        admission_adult_cents: 1750,
        price_verified_at: '2026-11-20T09:30:00.000Z',
        rating_count: 12,
        rating_mean: 4.3,
      }),
      null,
      reviewList([]),
      two,
    );
  const inOrder = (html: string, markers: string[]) => {
    const at = markers.map((marker) => html.indexOf(marker));
    expect(at, markers.join(' < ')).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  };

  it('puts the image, name, status, actions, description, practical, score, reviews and details in order', () => {
    const html = full();
    inOrder(html, [
      '<figure class="museum-image">',
      '<h1>Voorbeeldmuseum</h1>',
      'Museumkaart geldig',
      '<div class="visit-actions"></div>',
      'Een kunstmuseum met een grote collectie.',
      '<h2 id="museum-practical">Praktisch</h2>',
      'Entree volwassene',
      '<h2 id="museum-score">',
      '<div class="my-review-slot"></div>',
      '<h2 id="museum-reviews">Reviews</h2>',
      'Tweede review.',
      '<div class="fold"><div class="fold-body" tabindex="-1"><p><a href="/musea/voorbeeld-museum/reviews">Lees alle 12 reviews',
      '<h2 id="museum-facts">Meer gegevens</h2>',
    ]);
    expect(html).toContain('Foto: Jane Doe');
    expect(html).toContain('href="/musea/voorbeeld-museum/reviews"'); // "Lees alle" and the score's own link
    expect(html).not.toMatch(/\sstyle=/);
    // The English page: the same order, the English words.
    inOrder(full('/en/museums/voorbeeld-museum'), [
      '<figure class="museum-image">',
      '<h1>Example Museum</h1>',
      'An art museum with a large collection.',
      '<h2 id="museum-practical">Practical</h2>',
      'Adult admission',
      '<h2 id="museum-reviews">Reviews</h2>',
      'Read all 12 reviews',
      '<h2 id="museum-facts">More details</h2>',
    ]);
  });

  it('gives the adult admission with its check date, and never calls it a saving', () => {
    for (const path of ['/musea/voorbeeld-museum', '/en/museums/voorbeeld-museum']) {
      const html = full(path);
      const practical = html.slice(html.indexOf('id="museum-practical"'), html.indexOf('id="museum-score"'));
      expect(practical).toMatch(/€\s?17[,.]50/);
      expect(practical).toMatch(/nagekeken 20 november 2026|checked 20 November 2026/);
      expect(practical).not.toMatch(/bespaar|saving|\bsave/i);
    }
    // No curated price: no admission row, not even a dash.
    expect(render('/musea/voorbeeld-museum')).not.toContain('Entree volwassene');
    // A price with no check date shows alone.
    const unchecked = render('/musea/voorbeeld-museum', detail({ admission_adult_cents: 900 }));
    expect(unchecked).toMatch(/€\s?9,00/);
    expect(unchecked).not.toContain('nagekeken');
  });

  it('shows "Lees alle" only when there is a next page, and no reviews section without reviews', () => {
    const noNext = render('/musea/voorbeeld-museum', detail({ rating_count: 2 }), null, reviewList([]), reviewList());
    expect(noNext).toContain('<h2 id="museum-reviews">Reviews</h2>');
    expect(noNext).not.toContain('Lees alle');
    const none = render('/musea/voorbeeld-museum', detail(), null, reviewList([]), reviewList([]));
    expect(none).not.toContain('id="museum-reviews"');
  });

  it('shows the fallback hero, the long unknown status and nothing else for a sparse museum', () => {
    const html = render(
      '/musea/voorbeeld-museum',
      detail({ museumkaart_status: 'unknown', mk_list: null, description_nl: null }),
      null,
      reviewList([]),
      reviewList([]),
    );
    expect(html).not.toContain('<figure');
    expect(html).toContain('class="province-defs"');
    expect(html).toMatch(/class="museum-hero">.*class="thumb place"/s);
    expect(html).toContain('Museumkaart onbekend: we hebben dit museum nog niet nagekeken.');
    // Not checked, so no list date follows the long text, even when a list is published.
    const listed = render('/musea/voorbeeld-museum', detail({ museumkaart_status: 'unknown' }));
    expect(listed).toContain('nog niet nagekeken.</span>');
    expect(listed).not.toMatch(/nog niet nagekeken\.<\/span><span class="muted">/);
    expect(html).toContain('Nog geen beoordelingen');
    expect(html).not.toContain('Entree volwassene');
    expect(html).not.toContain('id="museum-reviews"');
    expect(html).not.toContain('Een Nederlandse beschrijving.');
    // Without a point the fallback is the category tile.
    const tile = render('/musea/voorbeeld-museum', detail({ lat: null, lon: null }));
    expect(tile).toMatch(/class="museum-hero">.*class="thumb ink--art"/s);
    // The English page says it too.
    expect(render('/en/museums/voorbeeld-museum', detail({ museumkaart_status: 'unknown', mk_list: null }))).toContain(
      'Museumkaart unknown: we have not checked this museum yet.',
    );
  });

  it('leaves out a description that only repeats the place, and keeps one that says more', () => {
    expect(render('/musea/voorbeeld-museum', detail({ description_nl: 'museum in Haarlem' }))).not.toContain(
      'museum in Haarlem',
    );
    expect(
      render('/musea/voorbeeld-museum', detail({ description_nl: 'Museum in Noord-Holland, Nederland' })),
    ).not.toContain('Museum in Noord-Holland');
    expect(
      render(
        '/en/museums/voorbeeld-museum',
        detail({ description_en: 'museum in North Holland', description_nl: 'x' }),
      ),
    ).not.toContain('museum in North Holland');
    expect(render('/musea/voorbeeld-museum', detail({ description_nl: 'museum in Haarlem over kunst' }))).toContain(
      'museum in Haarlem over kunst',
    );
  });
});

describe('the museum page scores and the review pages (P3a)', () => {
  const rated = (over: Record<string, unknown> = {}) =>
    detail({
      rating_count: 12,
      rating_mean: 4.3,
      aspects: { ...detail().aspects, collection: { mean: 4.5, count: 6 } },
      ...over,
    });

  it('shows the score in the fold with the reviews link, or "Nog geen beoordelingen"', () => {
    const html = render('/musea/voorbeeld-museum', rated());
    expect(html).toContain('<h2 id="museum-score">Beoordelingen</h2>');
    expect(html).toContain('van 5 · 12 beoordelingen');
    expect(html).toContain('href="/musea/voorbeeld-museum/reviews"');
    expect(html).toContain('href="/hoe-wij-reviews-controleren"');
    expect(render('/en/museums/voorbeeld-museum', rated())).toContain('out of 5 · 12 ratings');
    const none = render('/musea/voorbeeld-museum');
    expect(none).toContain('Nog geen beoordelingen');
    expect(none).not.toContain('/musea/voorbeeld-museum/reviews');
  });

  it('shows the card score on a list card with a rating, and nothing on one without', () => {
    // The list fixture's museums have no rating: no card score at all.
    expect(render('/musea')).not.toContain('card-score');
    const queryClient = createQueryClient();
    queryClient.setQueryData(
      [apiPath.museums('')],
      MuseumListSchema.parse({
        items: [item({ rating_count: 3, rating_mean: 4 })],
        next_cursor: null,
        prev_cursor: null,
        offset: 0,
        total: 1,
      }),
    );
    queryClient.setQueryData([apiPath.provinces], provinces);
    setLocale('nl', { reload: false });
    const html = renderToStaticMarkup(
      <App
        path="/musea"
        queryClient={queryClient}
        config={{ brand: 'T', controller: 'T', contactEmail: 'a@b.nl', media: 'https://media.mjk.test' }}
      />,
    );
    expect(html).toContain('class="card-score cluster"');
    expect(html).toContain('<strong>4,0</strong>');
    expect(html).toContain('aria-label="Hoe wij reviews controleren"');
  });

  it("shows a museum's reviews under its name, a closed museum's too, and one review with a link back", () => {
    const closed = render('/musea/voorbeeld-museum/reviews', rated({ closed_on: '2025-12-31' }));
    expect(closed).toContain('<h1><a href="/musea/voorbeeld-museum">Voorbeeldmuseum</a></h1>');
    expect(closed).toContain('Gesloten per 31 december 2025');
    expect(closed).toContain('Mooie collectie.');
    expect(closed).toContain('Bezocht in september 2026');
    const single = render(`/en/reviews/${REVIEW_ID}`);
    expect(single).toContain('<h1>Review of Example Museum</h1>');
    expect(single).toContain('href="/en/museums/voorbeeld-museum/reviews"');
    expect(single).toContain('Mooie collectie.');
  });
});

describe('the list page', () => {
  it('pre-fills the filters from the query and links the next page', () => {
    const html = render('/musea?q=haarlem&province=NL-NH&category=art&mk=participating');
    expect(html).toContain('class="filters"');
    expect(html).toContain('name="q"');
    expect(html).toContain('value="haarlem"');
    expect(html).toContain('<option value="NL-NH" selected="">');
    expect(html).toContain('<option value="art" selected="">');
    expect(html).toContain('<input type="checkbox" name="mk" checked="" value="participating"/>');
    expect(html).toContain(
      'href="/musea?q=haarlem&amp;province=NL-NH&amp;category=art&amp;mk=participating&amp;cursor=abc123"',
    );
    expect(html).toContain('2 musea');
  });

  it('offers the rating filters as a GET form that works without JavaScript, pre-filled from the query', () => {
    const html = render('/musea?min_rating=4&kid_friendly=true');
    expect(html).toContain('<select id="f-min-rating" name="min_rating">');
    expect(html).toContain('<option value="4" selected="">4+</option>');
    expect(html).toContain('<option value="5">5</option>');
    expect(html).toContain('<input type="checkbox" name="kid_friendly" checked="" value="true"/>');
    expect(html).toContain('Minimale beoordeling<');
    expect(html).toContain('Kindvriendelijk (4 of hoger)');
    const plain = render('/musea');
    expect(plain).not.toContain('<input type="checkbox" name="kid_friendly" checked=""');
    expect(plain).not.toMatch(/<option value="[1-5]" selected/);
    // The map page shows the same filters.
    expect(render('/en/map?min_rating=2')).toContain('<option value="2" selected="">2+</option>');
  });

  it('leaves the filters empty without a query and shows an empty state', () => {
    const html = render('/musea');
    expect(html).toContain('<option value="" selected="">');
    expect(html).not.toMatch(/<option value="[^"]+" selected/);
    expect(html).not.toContain('checked=""');
    const empty = MuseumListSchema.parse({ items: [], next_cursor: null, prev_cursor: null, offset: 0, total: 0 });
    const resolved = routeOf('/musea');
    if (resolved.kind !== 'route') throw new Error('route');
    const queryClient = createQueryClient();
    queryClient.setQueryData([apiPath.museums('')], empty);
    queryClient.setQueryData([apiPath.provinces], provinces);
    setLocale('nl', { reload: false });
    expect(
      renderToStaticMarkup(
        <App
          path="/musea"
          queryClient={queryClient}
          config={{
            brand: 'Testmerk',
            controller: 'Test Beheerder',
            contactEmail: 'info@mjk.test',
            media: 'https://media.mjk.test',
          }}
        />,
      ),
    ).toContain('Geen musea gevonden');
  });

  it('shows the Museumkaart list line on the home page', () => {
    expect(render('/')).toContain('Museumkaart-lijst van november 2026: 512 musea');
    expect(render('/en/')).toContain('Museumkaart list of November 2026: 512 museums');
  });
});

describe('the map page (server-rendered: the filters and the list, never the map)', () => {
  it.each([
    [
      'nl',
      '/kaart?province=NL-NH&mk=participating',
      '<h1>Kaart</h1>',
      'Dezelfde musea als lijst',
      '2 musea',
      '/kaart',
      'Voorbeeldmuseum',
    ],
    [
      'en',
      '/en/map?province=NL-NH&mk=participating',
      '<h1>Map</h1>',
      'The same museums as a list',
      '2 museums',
      '/en/map',
      'Example Museum',
    ],
  ])(
    '%s: filters pre-filled, the list and the pager stay on the map page',
    (_l, path, h1, listHeading, total, action, name) => {
      const html = render(path);
      expect(html).toContain(h1);
      expect(html).toContain(`<form class="filters" action="${action}" method="get">`);
      expect(html).toContain('<option value="NL-NH" selected="">');
      expect(html).toContain('<input type="checkbox" name="mk" checked="" value="participating"/>');
      expect(html).toContain(listHeading);
      expect(html).toContain(total);
      expect(html).toContain('class="card-list"');
      expect(html).toContain(name);
      expect(html).toContain(`href="${action}?province=NL-NH&amp;mk=participating&amp;cursor=abc123"`);
    },
  );

  it('holds no map, no near-me button and no map element before hydration, and a note for no-JavaScript browsers', () => {
    for (const path of ['/kaart', '/en/map']) {
      const html = render(path);
      expect(html).not.toMatch(/maplibre/i);
      expect(html).not.toContain('museum-map');
      expect(html).not.toContain('near-me');
      expect(html).not.toContain('<canvas');
    }
    expect(render('/kaart')).toContain('<noscript><p>De kaart heeft JavaScript nodig.');
    expect(render('/en/map')).toContain('<noscript><p>The map needs JavaScript.');
  });
});

describe('the profile page', () => {
  const pm = (slug: string, over: Record<string, unknown> = {}) => ({
    slug,
    name: `Museum ${slug}`,
    name_en: null,
    place: 'Haarlem',
    province_code: 'NL-NH',
    categories: ['art'],
    ...over,
  });
  const profile = (over: Record<string, unknown> = {}) =>
    UserProfile.parse({
      handle: 'anna_b',
      display_name: 'Anna de Vries',
      member_since: '2026-03',
      indexable: false,
      progress: {
        list: {
          published_on: '2026-11-05',
          n: 512,
          visited: 37,
          provinces: [
            { code: 'NL-NH', n: 80, visited: 9 },
            { code: null, n: 3, visited: 0 },
          ],
        },
        all_time: 41,
        years: [{ year: 2026, museums: 12 }],
      },
      visits: {
        items: [
          { museum: pm('een'), visited_month: '2026-11', visits: 1 },
          { museum: pm('twee', { name_en: 'Two' }), visited_month: '2026-11', visits: 3 },
          { museum: pm('drie', { place: null }), visited_month: null, visits: 1 },
        ],
        next: 'abc',
      },
      wishlist: { items: [{ museum: pm('vier') }], next: null },
      ...over,
    });

  it('shows the name, initials, member month, progress with its list date, the log by month and the wishlist (NL)', () => {
    const html = render('/u/anna_b', detail(), profile());
    expect(html).toContain('<h1>Anna de Vries</h1>');
    expect(html).toContain('<span class="avatar" aria-hidden="true">AD</span>');
    expect(html).toContain('Lid sinds maart 2026');
    expect(html).toContain('van 512 musea met Museumkaart');
    expect(html).toContain('Lijst van november 2026');
    expect(html).toContain('<dt>ooit bezocht</dt><dd>41</dd>');
    expect(html).toContain('<h3>november 2026</h3>');
    expect(html).toContain('<h3>Eerder, datum onbekend</h3>');
    expect(html).toContain('href="/musea/twee"');
    expect(html).toContain('3 keer');
    expect(html).toContain('<h2 id="profile-wishlist">Verlanglijst</h2>'); // the header's menu has the word too
    expect(html).toContain('href="/musea/vier"');
    expect(html.match(/>Meer</g)).toHaveLength(1); // the log has a next page, the wishlist has not
    expect(html).not.toContain('style=');
  });

  it('uses English names and labels (EN)', () => {
    const html = render('/en/u/anna_b', detail(), profile());
    expect(html).toContain('Member since March 2026');
    expect(html).toContain('List of November 2026');
    expect(html).toContain('href="/en/museums/twee"');
    expect(html).toContain('>Two<');
    expect(html).toContain('Earlier, date unknown');
  });

  it('leaves a private list out and says so when nothing is shared', () => {
    const only = render('/u/anna_b', detail(), profile({ visits: null, wishlist: null }));
    expect(only).not.toContain('Bezochte musea');
    expect(only).not.toContain('profile-wishlist');
    expect(only).toContain('Voortgang');
    const none = render('/u/anna_b', detail(), profile({ progress: null, visits: null, wishlist: null }));
    expect(none).toContain('Anna de Vries deelt nog niets.');
    expect(none).not.toContain('Voortgang');
  });

  it("lists the member's reviews with the museum named, hides the section when there are none, and counts as sharing", () => {
    const withReview = render(
      '/u/anna_b',
      detail(),
      profile({ progress: null, visits: null, wishlist: null }),
      reviewList([review({ body: 'Mooi <b>huis</b>' })], 'abc'),
    );
    expect(withReview).toContain('<h2 id="profile-reviews">Reviews</h2>');
    expect(withReview).toContain('<h3><a href="/musea/voorbeeld-museum">Voorbeeldmuseum</a></h3>');
    expect(withReview).toContain('Mooi &lt;b&gt;huis&lt;/b&gt;');
    expect(withReview).toContain('>Meer<');
    expect(withReview).not.toContain('deelt nog niets');
    const none = render('/u/anna_b', detail(), profile());
    expect(none).not.toContain('profile-reviews');
  });

  it('keeps the design order: progress, saving, badges, stamps, then the log and the wishlist', () => {
    const html = render('/u/anna_b', detail(), profile({ savings: [{ year: 2026, net_cents: 11150 }] }));
    const at = (needle: string) => {
      const i = html.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    const order = [
      'id="profile-progress"',
      'id="profile-savings"',
      'id="badges-h"',
      'id="stamps-h"',
      'id="profile-visits"',
      'id="profile-wishlist"',
    ].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toMatch(/2026: €\s111,50 netto/);
    expect(html).toContain('href="#profile-visits"'); // the first page has a next page
    expect(html).not.toContain('style=');
  });

  it('has no saving block and no word of it while the switch is off', () => {
    const html = render('/u/anna_b', detail(), profile());
    expect(html).not.toContain('profile-savings');
    expect(html).not.toContain('netto');
    expect(render('/u/anna_b', detail(), profile({ savings: [] }))).not.toContain('profile-savings');
  });

  it('counts a saving as something shared, and leaves badges and stamps out of a private progress and log', () => {
    const only = render(
      '/u/anna_b',
      detail(),
      profile({ progress: null, visits: null, wishlist: null, savings: [{ year: 2026, net_cents: 500 }] }),
    );
    expect(only).toContain('id="profile-savings"');
    expect(only).not.toContain('deelt nog niets');
    expect(only).not.toContain('badges-h');
    expect(only).not.toContain('stamps-h');
  });

  it('escapes a hostile name', () => {
    const html = render('/u/anna_b', detail(), profile({ display_name: '<img src=x onerror=alert(1)>' }));
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img src=x');
  });
});

describe('the catalogue filters, chips, results line and pager (P3f WP4b)', () => {
  /** A page rendered over `answer` instead of the default two-museum list. */
  function renderList(path: string, answer: MuseumList): string {
    const resolved = routeOf(path);
    if (resolved.kind !== 'route') throw new Error('not a route');
    setLocale(resolved.route.locale, { reload: false });
    const queryClient = createQueryClient();
    for (const key of apiPathsOf(resolved.route)) {
      queryClient.setQueryData([key], key === apiPath.provinces ? provinces : answer);
    }
    return renderToStaticMarkup(
      <App
        path={path}
        queryClient={queryClient}
        config={{
          brand: 'Testmerk',
          controller: 'Test Beheerder',
          contactEmail: 'info@mjk.test',
          media: 'https://media.mjk.test',
        }}
      />,
    );
  }

  const nth = (i: number, over: Record<string, unknown> = {}) =>
    item({
      id: `7b0d0c3e-5b2e-4f3a-8a53-${String(i).padStart(12, '0')}`,
      slug: `museum-${i}`,
      name: `Museum ${i}`,
      ...over,
    });
  const page = (over: Record<string, unknown> = {}, overItem: Record<string, unknown> = {}): MuseumList =>
    MuseumListSchema.parse({
      items: Array.from({ length: 20 }, (_, i) => nth(i + 1, overItem)),
      next_cursor: 'nexttoken',
      prev_cursor: 'prevtoken',
      offset: 20,
      total: 1336,
      ...over,
    });
  const escaped = (href: string) => href.replaceAll('&', '&amp;');
  const route = (path: string) => {
    const resolved = routeOf(path);
    if (resolved.kind !== 'route') throw new Error('not a route');
    return resolved.route as Extract<Route, { page: 'museums' }>;
  };
  const form = (html: string) => html.slice(html.indexOf('<form class="filters"'));
  const panel = (html: string) => form(html).slice(form(html).indexOf('<details'), form(html).indexOf('</details>'));

  const ALL =
    '/musea?q=haarlem&province=NL-NH&municipality=GM0392&category=art&mk=participating&min_rating=4&kid_friendly=true';

  it('puts every filter in a GET <details> behind "Filters · n", with one chip each and the clear link', () => {
    const html = render(`${ALL}&sort=name`);
    expect(html).toContain('<form class="filters" action="/musea" method="get">');
    expect(html).toContain('<details class="filters-panel">');
    expect(html).toContain('Filters · 7');
    const chips = chipsOf(route(`${ALL}&sort=name`));
    expect(chips).toHaveLength(7);
    for (const chip of chips) expect(html).toContain(`<a href="${escaped(chip.href)}"`);
    expect(html.match(/: filter verwijderen"/g)).toHaveLength(7);
    for (const label of [
      '“haarlem”',
      'Provincie NL-NH',
      'Haarlem',
      'Kunst',
      'Museumkaart geldig',
      'Minstens 4 sterren',
    ]) {
      expect(html).toContain(`${label} <svg`);
    }
    expect(html).toContain('<input type="hidden" name="sort" value="name"/>');
    expect(html).toContain('<input type="hidden" name="municipality" value="GM0392"/>');
    expect(html).toContain(`href="${clearHref(route(ALL))}"`);
    expect(html).toContain('>Wis alles<');
    expect(html).toContain('>Toon musea<');
    // The suggestions come after hydration: the server render holds the datalist empty.
    expect(html).toContain('list="f-q-names"');
    expect(html).toContain('<datalist id="f-q-names"></datalist>');
  });

  it('sends the hidden sort only for sort=name, and shows no chips without a filter', () => {
    expect(render(ALL)).not.toContain('name="sort"');
    const plain = render('/musea');
    expect(plain).not.toContain('name="sort"');
    // Without an active filter the button says just "Filters" (no "· 0").
    expect(plain).not.toContain('Filters · ');
    expect(plain).toMatch(/<summary[^>]*>.*Filters<\/summary>/s);
    expect(plain).not.toContain('class="chips"');
    expect(render('/kaart?sort=name')).toContain('<input type="hidden" name="sort" value="name"/>');
  });

  it('names a chip in English, and the raw value of a category it does not know', () => {
    const html = render('/en/museums?q=a&min_rating=2&category=bogus');
    expect(html).toContain('aria-label="Active filters"');
    expect(html).toContain('aria-label="At least 2 stars: remove filter"');
    expect(html).toContain('aria-label="bogus: remove filter"');
  });

  it('keeps the search field outside the panel on the search page, without a q chip', () => {
    const html = render('/zoeken?q=haarlem&category=art');
    const f = form(html);
    expect(f.indexOf('name="q"')).toBeGreaterThan(-1);
    expect(f.indexOf('name="q"')).toBeLessThan(f.indexOf('<details'));
    expect(panel(html)).not.toContain('name="q"');
    expect(html).toContain('>Zoek een museum of plaats<');
    expect(html).toContain('Filters · 1');
    expect(html.match(/: filter verwijderen"/g)).toHaveLength(1);
    expect(html).not.toContain('“haarlem”');
    expect(html).toContain('<form class="filters" action="/zoeken" method="get">');
    expect(html).not.toContain('name="sort"');
    expect(html).not.toContain('aria-label="Volgorde"');
    // Without a q the form is the field alone (and the hint).
    const bare = render('/zoeken');
    expect(form(bare)).not.toContain('<details');
    expect(form(bare)).toContain('name="q"');
  });

  it('puts the search field in the panel of the list, province and map pages', () => {
    for (const path of ['/musea', '/provincie/noord-holland', '/kaart']) {
      expect(panel(render(path)), path).toContain('name="q"');
    }
  });

  it('has no province field and no province chip on a province page', () => {
    const html = render('/provincie/noord-holland?category=art&province=NL-GE');
    expect(panel(html)).not.toContain('name="province"');
    expect(html).toContain('<form class="filters" action="/provincie/noord-holland" method="get">');
    expect(html).toContain('Filters · 1');
    expect(html).not.toContain('Provincie NL-GE');
  });

  it('shows the count, the sort links and the current sort', () => {
    const html = render('/musea');
    expect(html).toContain('<p class="results-line__total">2 musea</p>');
    expect(html).toContain('aria-label="Volgorde"');
    expect(html).toMatch(/<a href="\/musea" aria-current="true">Aanbevolen<\/a>/);
    expect(html).toContain('<a href="/musea?sort=name">Naam</a>');
    expect(render('/musea?sort=name')).toMatch(/<a href="\/musea\?sort=name" aria-current="true">Naam<\/a>/);
    expect(render('/musea?q=haarlem')).not.toContain('aria-label="Volgorde"');
    expect(renderList('/musea', page({ total: 1336 }))).toContain('1.336 musea');
    expect(render('/en/museums')).toContain('>2 museums<');
  });

  it('shows where you are with a previous and a next link, from the list offset', () => {
    const html = renderList('/musea?category=art', page());
    expect(html).toContain('<nav class="pager" aria-label="Pagina’s">');
    expect(html).toContain('21–40 van 1.336');
    expect(html).toContain('<a href="/musea?category=art&amp;cursor=prevtoken" rel="prev">');
    expect(html).toContain('Vorige');
    expect(html).toContain('href="/musea?category=art&amp;cursor=nexttoken"');
    expect(html).toContain('Volgende');
    // The second page's previous link is the first page, which has no cursor.
    const second = renderList('/musea?category=art&cursor=x', page({ prev_cursor: null, offset: 20 }));
    expect(second).toContain('<a href="/musea?category=art" rel="prev">');
    // The first page has no previous link, the last page no next link, and one page no pager at all.
    const first = renderList('/musea', page({ offset: 0, prev_cursor: null }));
    expect(first).toContain('1–20 van 1.336');
    expect(first).not.toContain('Vorige');
    expect(first).toContain('Volgende');
    const last = renderList('/musea', page({ offset: 1320, items: page().items.slice(0, 16), next_cursor: null }));
    expect(last).toContain('1.321–1.336 van 1.336');
    expect(last).not.toContain('Volgende');
    expect(render('/musea')).toContain('1–2 van 2');
    const single = renderList('/musea', page({ offset: 0, prev_cursor: null, next_cursor: null, total: 20 }));
    expect(single).not.toContain('class="pager"');
    expect(single).not.toContain('Volgende');
    // A page past the end (a stale cursor) shows no impossible range, only the way back.
    const past = renderList('/musea?cursor=x', page({ items: [], offset: 20, total: 20, next_cursor: null }));
    expect(past).toContain('<a href="/musea?cursor=prevtoken" rel="prev">');
    expect(past).not.toContain('pager__position');
    expect(past).not.toContain('21–20');
  });

  it('credits the outlines only when a card draws one', () => {
    const credit = 'Provinciegrenzen: CBS, PDOK (vereenvoudigd)';
    expect(render('/musea')).toContain(
      `${credit} · <a href="https://creativecommons.org/licenses/by/4.0/" rel="noopener noreferrer">CC BY 4.0</a>`,
    );
    const plain = renderList('/musea', page({}, { province_code: null, lat: null, lon: null }));
    expect(plain).not.toContain(credit);
    expect(render('/en/museums')).toContain('Province boundaries: CBS, PDOK (simplified)');
  });

  it('renders the outlines once, and the cards at the right heading level', () => {
    for (const path of ['/musea', '/zoeken?q=haarlem', '/provincie/noord-holland', '/kaart', '/en/map']) {
      expect(render(path).match(/class="province-defs"/g), path).toHaveLength(1);
    }
    expect(render('/musea')).toContain('<h2 class="museum-card__name">');
    expect(render('/musea')).not.toContain('<h3 class="museum-card__name">');
    const map = render('/kaart');
    expect(map).toContain('<h3 class="museum-card__name">');
    expect(map).not.toContain('<h2 class="museum-card__name">');
    expect(map).toContain('<h2 id="museum-list-heading">');
  });

  it('draws no style attribute or style element', () => {
    for (const path of [
      ALL,
      `${ALL}&sort=name`,
      '/zoeken?q=haarlem',
      '/provincie/noord-holland',
      '/kaart',
      '/en/map',
    ]) {
      const html = render(path);
      expect(html, path).not.toMatch(/\sstyle=/);
      expect(html, path).not.toContain('<style');
    }
    expect(renderList('/musea', page())).not.toMatch(/\sstyle=/);
  });
});
