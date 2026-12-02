import { PROVINCE_CODES } from '@mjk/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  apiPath,
  apiPathsOf,
  chipsOf,
  clearHref,
  FILTER_PARAMS,
  inLocale,
  localeOf,
  PROVINCE_SLUGS,
  pageHref,
  pathOf,
  type Resolved,
  type Route,
  routeOf,
  sortHrefs,
} from '../src/lib/routes.ts';

/** Omit over each member of the union, not over the union. */
type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type WithoutLocale = DistOmit<Route, 'locale'>;

const UUID = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5b';

const route = (path: string): Route => {
  const r = routeOf(path);
  if (r.kind !== 'route') throw new Error(`${path} redirects`);
  return r.route;
};

describe('routeOf: the A§15.2 table', () => {
  const pairs: [string, string, WithoutLocale][] = [
    ['/', '/en/', { page: 'home' }],
    ['/musea', '/en/museums', { page: 'museums', query: '' }],
    [
      '/musea/rijksmuseum-amsterdam',
      '/en/museums/rijksmuseum-amsterdam',
      { page: 'museum', slug: 'rijksmuseum-amsterdam' },
    ],
    [
      '/provincie/noord-holland',
      '/en/province/noord-holland',
      { page: 'province', province: 'noord-holland', query: '' },
    ],
    ['/provincie/fryslan', '/en/province/fryslan', { page: 'province', province: 'fryslan', query: '' }],
    ['/kaart', '/en/map', { page: 'map', query: '' }],
    ['/zoeken', '/en/search', { page: 'search', query: '' }],
    ['/privacy', '/en/privacy', { page: 'legal', doc: 'privacy' }],
    ['/voorwaarden', '/en/terms', { page: 'legal', doc: 'terms' }],
    ['/contact', '/en/contact', { page: 'legal', doc: 'contact' }],
    ['/hoe-wij-reviews-controleren', '/en/how-we-check-reviews', { page: 'legal', doc: 'reviews' }],
    ['/over', '/en/about', { page: 'legal', doc: 'about' }],
    ['/paspoort', '/en/passport', { page: 'shell', app: 'passport' }],
    ['/verlanglijst', '/en/wishlist', { page: 'shell', app: 'wishlist' }],
    ['/account', '/en/account', { page: 'shell', app: 'account' }],
    ['/inloggen', '/en/sign-in', { page: 'shell', app: 'signin' }],
    ['/welkom', '/en/welcome', { page: 'shell', app: 'welcome' }],
    ['/u/anna_b', '/en/u/anna_b', { page: 'profile', handle: 'anna_b' }],
    [
      '/musea/rijksmuseum-amsterdam/reviews',
      '/en/museums/rijksmuseum-amsterdam/reviews',
      { page: 'museum-reviews', slug: 'rijksmuseum-amsterdam' },
    ],
    [`/reviews/${UUID}`, `/en/reviews/${UUID}`, { page: 'review', id: UUID }],
    ['/melden', '/en/report', { page: 'report', item: '' }],
    ['/bezwaar', '/en/appeal', { page: 'appeal' }],
    [`/u/${'a'.repeat(30)}`, `/en/u/${'a'.repeat(30)}`, { page: 'profile', handle: 'a'.repeat(30) }],
  ];

  it.each(pairs)('%s and %s', (nl, en, expected) => {
    expect(route(nl)).toEqual({ ...expected, locale: 'nl' });
    expect(route(en)).toEqual({ ...expected, locale: 'en' });
    expect(pathOf(route(nl))).toBe(nl);
    expect(pathOf(route(en))).toBe(en);
    expect(pathOf(inLocale(route(nl), 'en'))).toBe(en);
  });

  it.each([
    '/museums',
    '/en/musea',
    '/musea/Rijksmuseum',
    '/musea/a--b',
    // The one three-segment form is /musea/<slug>/reviews; every other path of three is a 404.
    '/musea/x/reviewz',
    '/musea/x/reviews/y',
    '/en/museums/Bad_Slug/reviews',
    '/museums/x/reviews',
    '/en/musea/x/reviews',
    '/provincie/utrecht/reviews',
    '/u/anna_b/reviews',
    '/reviews',
    '/reviews/x',
    `/reviews/${UUID.toUpperCase()}`,
    `/reviews/${UUID}/x`,
    `/reviews/${UUID.slice(0, 35)}`,
    `/en/reviews/${UUID}0`,
    '/en/review/0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5b',
    '/provincie/north-holland',
    '/en/province/friesland',
    '/u/Someone',
    '/u/ab',
    '/u/a-b',
    `/u/${'a'.repeat(31)}`,
    '/u/someone/x',
    '/en/u',
    '/welcome',
    '/en/welkom',
    '/melden/x',
    '/bezwaar/x',
    '/en/melden',
    '/en/bezwaar',
    '/report',
    '/appeal',
    '/enx',
    '//evil.example',
    'musea',
    '',
  ])('%s is not found', (path) => {
    expect(route(path).page).toBe('not_found');
  });

  it('keeps the slug cap of the API', () => {
    expect(route(`/musea/${'a'.repeat(120)}`).page).toBe('museum');
    expect(route(`/musea/${'a'.repeat(121)}`).page).toBe('not_found');
  });

  it.each<[string, Resolved]>([
    ['/en', { kind: 'redirect', location: '/en/' }],
    ['/en?x=1', { kind: 'redirect', location: '/en/' }],
    ['/musea/', { kind: 'redirect', location: '/musea' }],
    ['/musea/x/reviews/', { kind: 'redirect', location: '/musea/x/reviews' }],
    [`/en/reviews/${UUID}/`, { kind: 'redirect', location: `/en/reviews/${UUID}` }],
    ['/musea/?province=NL-NH&utm=x', { kind: 'redirect', location: '/musea?province=NL-NH' }],
    ['/en/museums/rijksmuseum//', { kind: 'redirect', location: '/en/museums/rijksmuseum' }],
  ])('%s redirects to the canonical path', (path, expected) => {
    expect(routeOf(path)).toEqual(expected);
  });

  it.each(['//evil.example/', '/\\evil.example/', '/en//', '//', '/nope/'])(
    '%s never redirects (no open redirect)',
    (path) => {
      expect(routeOf(path)).toEqual({ kind: 'route', route: { page: 'not_found', locale: localeOf(path) } });
    },
  );

  // A request line may be ~16 KB (Node's header cap, Cloudflare's URL limit). `/\/+$/` took ~200 ms
  // on the first shape: routeOf runs on the single `ssr` event loop, so every shape stays linear.
  const N = 16_000;
  it.each<[string, string, Resolved]>([
    ['slashes, then x/', `${'/'.repeat(N)}x/`, { kind: 'route', route: { page: 'not_found', locale: 'nl' } }],
    ['en, slashes, then x/', `/en${'/'.repeat(N)}x/`, { kind: 'route', route: { page: 'not_found', locale: 'en' } }],
    ['only slashes', '/'.repeat(N), { kind: 'route', route: { page: 'not_found', locale: 'nl' } }],
    [
      'a long slug-like segment',
      `/musea/${'a-'.repeat(N / 2)}!/`,
      { kind: 'route', route: { page: 'not_found', locale: 'nl' } },
    ],
    ['many segments', `/musea${'/a'.repeat(N / 2)}/`, { kind: 'route', route: { page: 'not_found', locale: 'nl' } }],
    ['a long query', `/musea/?${'q=&'.repeat(N / 3)}`, { kind: 'redirect', location: '/musea' }],
  ])('a hostile 16 KB path (%s) resolves in linear time', (_n, path, expected) => {
    const start = performance.now();
    expect(routeOf(path)).toEqual(expected);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe('query parameters', () => {
  it('keeps the list parameters in a fixed order and drops the rest', () => {
    expect(route('/musea?utm_source=x&mk=participating&q=van+gogh&province=NL-NH&q=second')).toEqual({
      page: 'museums',
      locale: 'nl',
      query: 'q=van+gogh&province=NL-NH&mk=participating',
    });
  });

  it('keeps the rating filters right after mk, on the list, the map and the points path', () => {
    const query = 'utm=x&kid_friendly=true&min_rating=4&mk=participating&q=a&sort=name';
    expect(route(`/musea?${query}`)).toMatchObject({
      query: 'q=a&mk=participating&min_rating=4&kid_friendly=true&sort=name',
    });
    expect(route(`/en/map?${query}`)).toMatchObject({
      query: 'q=a&mk=participating&min_rating=4&kid_friendly=true&sort=name',
    });
    expect(apiPath.points('sort=name&kid_friendly=true&min_rating=4&mk=participating')).toBe(
      '/api/v1/museums/points?mk=participating&min_rating=4&kid_friendly=true',
    );
    expect(route('/provincie/utrecht?min_rating=4')).toMatchObject({ query: 'min_rating=4' });
  });

  it('builds the review paths', () => {
    expect(apiPath.museumReviews('a-b')).toBe('/api/v1/museums/a-b/reviews');
    expect(apiPath.review(UUID)).toBe(`/api/v1/reviews/${UUID}`);
    expect(apiPath.userReviews('anna_b')).toBe('/api/v1/users/anna_b/reviews');
  });

  it('drops empty form fields', () => {
    expect(route('/musea?q=&province=&category=art&mk=')).toMatchObject({ query: 'category=art' });
    expect(route('/zoeken?q=%20%20')).toMatchObject({ query: '' });
  });

  it('keeps the list filters on a province page and all but sort on search', () => {
    expect(route('/provincie/utrecht?cursor=abc&q=x')).toMatchObject({ query: 'q=x&cursor=abc' });
    expect(route('/zoeken?q=rijks&province=NL-NH&cursor=c')).toMatchObject({
      query: 'q=rijks&province=NL-NH&cursor=c',
    });
  });
});

describe('the report and appeal pages (P3c)', () => {
  const ITEMS = [`review:${UUID}`, `media:${UUID}`, 'profile:anna_b'];

  it.each(ITEMS)('keeps the item %s and drops every other parameter', (item) => {
    const query = new URLSearchParams({ item }).toString();
    for (const [path, locale] of [
      [`/melden?utm=x&item=${encodeURIComponent(item)}&q=1`, 'nl'],
      [`/en/report?item=${encodeURIComponent(item)}&lat=52`, 'en'],
    ] as const) {
      const r = route(path);
      expect(r).toEqual({ page: 'report', locale, item });
      expect(pathOf(r)).toBe(`${locale === 'en' ? '/en/report' : '/melden'}?${query}`);
      expect(routeOf(pathOf(r))).toEqual({ kind: 'route', route: r });
      expect(pathOf(inLocale(r, locale === 'en' ? 'nl' : 'en'))).toBe(
        `${locale === 'en' ? '/melden' : '/en/report'}?${query}`,
      );
    }
  });

  it.each([
    'item=',
    'item=review',
    'item=review:',
    'item=review:x',
    `item=review:${UUID}0`,
    `item=media:${UUID.slice(1)}`,
    `item=profile:${'a'.repeat(31)}`,
    'item=profile:Anna',
    'item=user:anna_b',
    `item=${'a'.repeat(16_000)}`,
    '',
  ])('treats a malformed item (%s) as none', (search) => {
    const r = route(`/melden${search === '' ? '' : `?${search}`}`);
    expect(r).toEqual({ page: 'report', locale: 'nl', item: '' });
    expect(pathOf(r)).toBe('/melden');
  });

  it('never keeps a query on the appeal page and ignores its fragment-like text', () => {
    expect(route('/bezwaar?item=x&ref=y')).toEqual({ page: 'appeal', locale: 'nl' });
    expect(pathOf(route('/en/appeal?x=1'))).toBe('/en/appeal');
  });

  it('redirects a trailing slash to the canonical path', () => {
    expect(routeOf('/melden/?utm=x')).toEqual({ kind: 'redirect', location: '/melden' });
    expect(routeOf(`/en/report/?item=review:${UUID}`)).toEqual({
      kind: 'redirect',
      location: `/en/report?item=review%3A${UUID}`,
    });
    expect(routeOf('/bezwaar/')).toEqual({ kind: 'redirect', location: '/bezwaar' });
  });

  it.each([
    ['slashes after the report path', `/melden${'/'.repeat(16_000)}x/`],
    ['a long report query', `/melden?${'item=a&'.repeat(2_500)}`],
    ['a long appeal path', `/bezwaar/${'a/'.repeat(8_000)}`],
  ])('resolves a hostile 16 KB path (%s) in linear time', (_n, path) => {
    const start = performance.now();
    routeOf(path);
    expect(performance.now() - start).toBeLessThan(50);
  });

  it('needs no API data', () => {
    expect(apiPathsOf(route(`/melden?item=review:${UUID}`))).toEqual([]);
    expect(apiPathsOf(route('/en/appeal'))).toEqual([]);
  });
});

describe('apiPathsOf', () => {
  it.each<[string, string[]]>([
    ['/', ['/api/v1/provinces', '/api/v1/mk-list', '/api/v1/reviews/recent']],
    ['/musea', ['/api/v1/museums', '/api/v1/provinces']],
    ['/musea?province=NL-NH&q=x', ['/api/v1/museums?q=x&province=NL-NH', '/api/v1/provinces']],
    [
      '/en/museums/kroller-muller-museum-otterlo',
      [
        '/api/v1/museums/kroller-muller-museum-otterlo',
        '/api/v1/museums/kroller-muller-museum-otterlo/reviews?limit=2',
      ],
    ],
    ['/provincie/noord-holland?cursor=abc', ['/api/v1/provinces', '/api/v1/museums?province=NL-NH&cursor=abc']],
    ['/zoeken', []],
    ['/zoeken?q=rijks', ['/api/v1/museums?q=rijks', '/api/v1/provinces']],
    ['/en/u/anna_b', ['/api/v1/users/anna_b', '/api/v1/users/anna_b/reviews']],
    [
      '/musea/rijksmuseum-amsterdam/reviews',
      ['/api/v1/museums/rijksmuseum-amsterdam', '/api/v1/museums/rijksmuseum-amsterdam/reviews'],
    ],
    [`/en/reviews/${UUID}`, [`/api/v1/reviews/${UUID}`]],
    ['/welkom', []],
    ['/kaart', ['/api/v1/museums', '/api/v1/provinces']],
    [
      '/kaart?province=NL-NH&mk=participating',
      ['/api/v1/museums?province=NL-NH&mk=participating', '/api/v1/provinces'],
    ],
    ['/en/map?q=x&cursor=abc&utm=1', ['/api/v1/museums?q=x&cursor=abc', '/api/v1/provinces']],
    ['/privacy', []],
    ['/en/about', []],
    ['/inloggen', []],
  ])('%s needs %j', (path, expected) => {
    expect(apiPathsOf(route(path))).toEqual(expected);
  });
});

describe('the map page query and the points path', () => {
  it('keeps the list parameters like the list page', () => {
    expect(route('/kaart?utm=x&mk=participating&q=van+gogh&province=NL-NH&sort=name&limit=5&cursor=c')).toEqual({
      page: 'map',
      locale: 'nl',
      query: 'q=van+gogh&province=NL-NH&mk=participating&sort=name&limit=5&cursor=c',
    });
    expect(pathOf(route('/en/map?province=NL-NH'))).toBe('/en/map?province=NL-NH');
  });

  it.each<[string, string]>([
    ['', '/api/v1/museums/points'],
    ['province=NL-NH&mk=participating', '/api/v1/museums/points?province=NL-NH&mk=participating'],
    // The points contract takes no paging or sorting parameter (any other one is a 400).
    ['q=x&sort=name&limit=5&cursor=abc', '/api/v1/museums/points?q=x'],
    ['sort=name&cursor=abc', '/api/v1/museums/points'],
    [
      'category=art&municipality=GM0392&q=a&province=NL-UT&mk=participating',
      '/api/v1/museums/points?q=a&province=NL-UT&municipality=GM0392&category=art&mk=participating',
    ],
  ])('apiPath.points(%j)', (query, expected) => {
    expect(apiPath.points(query)).toBe(expected);
  });

  it.each<[string, string]>([
    ['/kaart?museum=rijksmuseum-amsterdam', 'nl'],
    ['/en/map?museum=rijksmuseum-amsterdam', 'en'],
  ])('keeps a slug-shaped museum on %s', (path, locale) => {
    expect(route(path)).toStrictEqual({ page: 'map', locale, query: '', museum: 'rijksmuseum-amsterdam' });
  });

  it.each(['Rijksmuseum', '../x', 'a'.repeat(121), '', '%00', 'a%20b', '-a', 'a--b'])(
    'drops the museum %j',
    (value) => {
      expect(route(`/kaart?museum=${value}`)).toStrictEqual({ page: 'map', locale: 'nl', query: '' });
    },
  );

  it('takes the first museum value, ignores it on other pages, and keeps it out of the API paths', () => {
    expect(route('/kaart?museum=a-b&museum=c-d')).toMatchObject({ museum: 'a-b' });
    expect(route('/kaart?museum=Bad&museum=c-d')).not.toHaveProperty('museum');
    expect(route('/musea?museum=a-b')).toStrictEqual({ page: 'museums', locale: 'nl', query: '' });
    const r = route('/kaart?mk=participating&museum=a-b');
    expect(apiPathsOf(r)).toEqual(apiPathsOf(route('/kaart?mk=participating')));
  });

  it('writes museum last, round-trips, and survives the trailing-slash redirect and the language link', () => {
    const r = route('/kaart?museum=a-b&mk=participating');
    expect(pathOf(r)).toBe('/kaart?mk=participating&museum=a-b');
    expect(pathOf(route('/kaart?museum=a-b'))).toBe('/kaart?museum=a-b');
    for (const path of ['/kaart', '/en/map?mk=participating', '/kaart?museum=a-b', '/en/map?q=x&museum=a-b']) {
      expect(route(pathOf(route(path)))).toStrictEqual(route(path));
    }
    expect(routeOf('/kaart/?museum=a-b')).toEqual({ kind: 'redirect', location: '/kaart?museum=a-b' });
    expect(pathOf(inLocale(r, 'en'))).toBe('/en/map?mk=participating&museum=a-b');
  });

  it('drops museum from every list link', () => {
    const r = route('/kaart?province=NL-NH&sort=name&museum=a-b') as Extract<Route, { page: 'map' }>;
    const hrefs = [
      ...chipsOf(r).map((c) => c.href),
      sortHrefs(r)?.rank,
      sortHrefs(r)?.name,
      clearHref(r),
      pageHref(r, 'c'),
      pageHref(r, null),
    ];
    expect(hrefs.length).toBe(6);
    for (const href of hrefs) expect(href).not.toContain('museum');
  });

  it.each<[string, string, Resolved]>([
    [
      'dashes then !',
      `/kaart?museum=${'a-'.repeat(8000)}!`,
      { kind: 'route', route: { page: 'map', locale: 'nl', query: '' } },
    ],
    [
      'one long run',
      `/kaart?museum=${'a'.repeat(16000)}`,
      { kind: 'route', route: { page: 'map', locale: 'nl', query: '' } },
    ],
    [
      'dash run, EN',
      `/en/map?museum=${'-'.repeat(16000)}`,
      { kind: 'route', route: { page: 'map', locale: 'en', query: '' } },
    ],
    [
      'repeated key',
      `/kaart?${'museum=a&'.repeat(1800)}`,
      { kind: 'route', route: { page: 'map', locale: 'nl', query: '', museum: 'a' } },
    ],
    [
      'encoded slashes',
      `/kaart?museum=${'%2F'.repeat(5000)}`,
      { kind: 'route', route: { page: 'map', locale: 'nl', query: '' } },
    ],
    ['trailing slash', `/kaart/?museum=${'a-'.repeat(8000)}`, { kind: 'redirect', location: '/kaart' }],
  ])('a hostile 16 KB map path (%s) resolves in linear time', (_n, path, expected) => {
    const start = performance.now();
    expect(routeOf(path)).toStrictEqual(expected);
    expect(performance.now() - start).toBeLessThan(50);
  });

  it('builds the near path from two rounded values', () => {
    expect(apiPath.near('52.373', '4.890')).toBe('/api/v1/museums/near?lat=52.373&lon=4.890');
  });
});

describe('province slugs', () => {
  it('name all twelve provinces once', () => {
    expect(Object.values(PROVINCE_SLUGS).toSorted()).toEqual([...PROVINCE_CODES].toSorted());
  });
});

describe('properties', () => {
  it('never throws, and a route survives its own canonical path', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (pathname, search) => {
        const path = `/${pathname}${search === '' ? '' : `?${search}`}`;
        const resolved = routeOf(path);
        if (resolved.kind === 'redirect') {
          expect(resolved.location.startsWith('/')).toBe(true);
          expect(resolved.location.startsWith('//')).toBe(false);
          return;
        }
        if (resolved.route.page === 'not_found') return;
        expect(routeOf(pathOf(resolved.route))).toEqual(resolved);
        for (const locale of ['nl', 'en'] as const) {
          const other = inLocale(resolved.route, locale);
          expect(routeOf(pathOf(other))).toEqual({ kind: 'route', route: other });
        }
      }),
      { numRuns: 2000 },
    );
  });
});

describe('catalogue URLs (P3f WP4a)', () => {
  type ListRoute = Parameters<typeof chipsOf>[0];
  const list = (path: string) => route(path) as ListRoute;
  const params = (href: string) => new URLSearchParams((route(href) as ListRoute).query);
  const all =
    'q=a&province=NL-NH&municipality=Haarlem&category=art&mk=true&min_rating=4&kid_friendly=true&sort=name&limit=10&cursor=c';

  it('keeps the right parameters per page', () => {
    expect(list('/zoeken?q=a&province=NL-NH&sort=name&x=1').query).toBe('q=a&province=NL-NH');
    expect(list('/provincie/utrecht?province=NL-NH&category=art&cursor=c').query).toBe('category=art&cursor=c');
    expect(list('/en/search?sort=name&q=a').query).toBe('q=a');
    expect(list('/en/province/utrecht?sort=name&province=NL-NH').query).toBe('sort=name');
  });

  it('chips drop exactly their parameter and the cursor', () => {
    const r = list(`/musea?${all}`);
    const chips = chipsOf(r);
    expect(chips.map((c) => c.param)).toEqual([...FILTER_PARAMS]);
    for (const c of chips) {
      const expected = new URLSearchParams(r.query);
      expected.delete(c.param);
      expected.delete('cursor');
      expect(Object.fromEntries(params(c.href))).toEqual(Object.fromEntries(expected));
    }
    expect(chipsOf(list('/zoeken?q=a&mk=true')).map((c) => c.param)).toEqual(['mk']);
    expect(chipsOf(list('/provincie/utrecht?category=art&q=x')).map((c) => c.param)).toEqual(['q', 'category']);
    expect(chipsOf(list('/musea'))).toEqual([]);
  });

  it('sortHrefs differ only in sort', () => {
    const s = sortHrefs(list('/musea?province=NL-NH&sort=name&cursor=c&limit=5'));
    expect(s?.current).toBe('name');
    expect(s?.rank).toBe('/musea?province=NL-NH&limit=5');
    expect(s?.name).toBe('/musea?province=NL-NH&sort=name&limit=5');
    expect(sortHrefs(list(`/en/map?${all}`))).toBeNull();
    expect(sortHrefs(list('/zoeken?q=a'))).toBeNull();
    expect(sortHrefs(list('/provincie/utrecht'))?.current).toBe('rank');
  });

  it('clearHref and pageHref', () => {
    expect(clearHref(list(`/musea?${all}`))).toBe('/musea');
    expect(clearHref(list(`/en/map?${all}`))).toBe('/en/map');
    expect(clearHref(list('/provincie/utrecht?category=art'))).toBe('/provincie/utrecht');
    expect(clearHref(list('/zoeken?q=a&mk=true&cursor=c'))).toBe('/zoeken?q=a');
    const r = list('/musea?q=a&cursor=old');
    expect(pageHref(r, 'new')).toBe('/musea?q=a&cursor=new');
    expect(pageHref(list('/musea?q=a'), 'n')).toBe('/musea?q=a&cursor=n');
    expect(pageHref(r, null)).toBe('/musea?q=a');
  });

  it('every returned href round-trips', () => {
    for (const path of [`/musea?${all}`, `/en/map?${all}`, `/provincie/utrecht?${all}`, `/zoeken?${all}`]) {
      const r = list(path);
      const sorts = sortHrefs(r);
      const hrefs = [
        ...chipsOf(r).map((c) => c.href),
        clearHref(r),
        pageHref(r, 'x'),
        pageHref(r, null),
        ...(sorts === null ? [] : [sorts.rank, sorts.name]),
      ];
      for (const h of hrefs) expect(pathOf(route(h))).toBe(h);
    }
  });

  it('apiPathsOf of a search', () => {
    expect(apiPathsOf(list('/zoeken'))).toEqual([]);
    expect(apiPathsOf(list('/zoeken?q=a&mk=true'))).toEqual([apiPath.museums('q=a&mk=true'), apiPath.provinces]);
  });

  it('property: a chip drops exactly one filter and the cursor', () => {
    const value = fc.option(fc.constantFrom('a', 'b', '1'));
    fc.assert(
      fc.property(
        fc.record({ q: value, mk: value, category: value, province: value }),
        fc.boolean(),
        (given, cursor) => {
          const qs = new URLSearchParams();
          for (const [k, v] of Object.entries(given)) if (v !== null) qs.set(k, v);
          if (cursor) qs.set('cursor', 'c');
          const r = list(`/musea?${qs}`);
          for (const c of chipsOf(r)) {
            const want = new URLSearchParams(r.query);
            want.delete(c.param);
            want.delete('cursor');
            expect(Object.fromEntries(params(c.href))).toEqual(Object.fromEntries(want));
          }
          expect(chipsOf(r).length).toBe(Object.values(given).filter((v) => v !== null).length);
        },
      ),
    );
  });
});
