import { HANDLE_RE, type ProvinceCode, parseReportItem, SLUG_MAX, SLUG_RE } from '@mjk/contracts';

// The one route table (A§15.2, F1's routeOf), shared by the `ssr` role (through the SSR bundle)
// and the client. Pure: no DOM, no fetch. NL at `/`, EN under `/en/`; the locale comes from the
// URL only (ADR-0013).

export type Locale = 'nl' | 'en';
export type LegalDoc = 'privacy' | 'terms' | 'contact' | 'reviews' | 'about';
export type ShellApp = 'passport' | 'wishlist' | 'account' | 'signin' | 'welcome';

/** Province slugs from the Dutch name in both languages (owner, Q4). */
export const PROVINCE_SLUGS = {
  drenthe: 'NL-DR',
  flevoland: 'NL-FL',
  fryslan: 'NL-FR',
  gelderland: 'NL-GE',
  groningen: 'NL-GR',
  limburg: 'NL-LI',
  'noord-brabant': 'NL-NB',
  'noord-holland': 'NL-NH',
  overijssel: 'NL-OV',
  utrecht: 'NL-UT',
  zeeland: 'NL-ZE',
  'zuid-holland': 'NL-ZH',
} as const satisfies Record<string, ProvinceCode>;
export type ProvinceSlug = keyof typeof PROVINCE_SLUGS;

export type Route =
  | { page: 'home'; locale: Locale }
  /** `query`: the kept list parameters, URL-encoded, '' for none. */
  | { page: 'museums'; locale: Locale; query: string }
  | { page: 'museum'; locale: Locale; slug: string }
  /** A museum's reviews (P3a): `/musea/<slug>/reviews`, the one three-segment path. */
  | { page: 'museum-reviews'; locale: Locale; slug: string }
  /** One review (P3a): `/reviews/<id>`, a lower-case uuid. */
  | { page: 'review'; locale: Locale; id: string }
  | { page: 'province'; locale: Locale; province: ProvinceSlug; query: string }
  | { page: 'search'; locale: Locale; query: string }
  /**
   * `museum` (P3i): a slug-shaped `?museum=` that centres the map on that museum and opens its card. Never part of
   * `query`, so it never reaches the API; absent unless well-formed. An unknown slug just gives the national view.
   */
  | { page: 'map'; locale: Locale; query: string; museum?: string }
  | { page: 'legal'; locale: Locale; doc: LegalDoc }
  | { page: 'shell'; locale: Locale; app: ShellApp }
  /** A member's public profile (P2c): `/u/<handle>`, the same segment in both languages. */
  | { page: 'profile'; locale: Locale; handle: string }
  /** The report form (P3c): `/melden?item=<kind>:<id>`; `item` is '' unless it is a well-formed `parseReportItem` string. */
  | { page: 'report'; locale: Locale; item: string }
  /** The appeal form (P3c): `/bezwaar`; the reference travels in the fragment, which no server ever sees. */
  | { page: 'appeal'; locale: Locale }
  | { page: 'not_found'; locale: Locale };

export type Page = Route['page'];
export type Resolved = { kind: 'route'; route: Route } | { kind: 'redirect'; location: string };

// The English segments are A§15.2's (owner, Q3).
const SEGMENT = {
  museums: { nl: 'musea', en: 'museums' },
  province: { nl: 'provincie', en: 'province' },
  map: { nl: 'kaart', en: 'map' },
  search: { nl: 'zoeken', en: 'search' },
  profile: { nl: 'u', en: 'u' },
  reviews: { nl: 'reviews', en: 'reviews' },
  report: { nl: 'melden', en: 'report' },
  appeal: { nl: 'bezwaar', en: 'appeal' },
} as const;

const LEGAL: Record<LegalDoc, Record<Locale, string>> = {
  privacy: { nl: 'privacy', en: 'privacy' },
  terms: { nl: 'voorwaarden', en: 'terms' },
  contact: { nl: 'contact', en: 'contact' },
  reviews: { nl: 'hoe-wij-reviews-controleren', en: 'how-we-check-reviews' },
  about: { nl: 'over', en: 'about' },
};

const SHELL: Record<ShellApp, Record<Locale, string>> = {
  passport: { nl: 'paspoort', en: 'passport' },
  wishlist: { nl: 'verlanglijst', en: 'wishlist' },
  account: { nl: 'account', en: 'account' },
  signin: { nl: 'inloggen', en: 'sign-in' },
  welcome: { nl: 'welkom', en: 'welcome' },
};

/**
 * The query parameters each page keeps, in this order (the API's list parameters, A§14). Any other
 * parameter is dropped, so a tracking parameter never turns a page into a 400. Values are the
 * API's to validate.
 */
const KEPT = {
  museums: ['q', 'province', 'municipality', 'category', 'mk', 'min_rating', 'kid_friendly', 'sort', 'limit', 'cursor'],
  // The map page shows the list's filters and the same list.
  map: ['q', 'province', 'municipality', 'category', 'mk', 'min_rating', 'kid_friendly', 'sort', 'limit', 'cursor'],
  // The page is the province preset, so `province` is not a parameter here.
  province: ['q', 'municipality', 'category', 'mk', 'min_rating', 'kid_friendly', 'sort', 'limit', 'cursor'],
  // With `q` the API orders by relevance and ignores `sort`.
  search: ['q', 'province', 'municipality', 'category', 'mk', 'min_rating', 'kid_friendly', 'limit', 'cursor'],
} as const;

/** The parameters of `GET /museums/points` (the contract's PointsQuery: any other one is a 400). */
const POINTS = ['q', 'province', 'municipality', 'category', 'mk', 'min_rating', 'kid_friendly'] as const;

function keep(search: string, names: readonly string[]): string {
  const given = new URLSearchParams(search);
  const kept = new URLSearchParams();
  for (const name of names) {
    const value = given.get(name);
    // An empty field from a GET form without JavaScript means "no filter".
    if (value !== null && value.trim() !== '') kept.set(name, value);
  }
  return kept.toString();
}

/** The `item` parameter if it is a well-formed report target, else '' (the page then says to use the report link). */
function reportItemOf(search: string): string {
  const item = new URLSearchParams(search).get('item');
  return item !== null && parseReportItem(item) !== null ? item : '';
}

const find = <K extends string>(table: Record<K, Record<Locale, string>>, locale: Locale, segment: string) =>
  (Object.keys(table) as K[]).find((key) => table[key][locale] === segment);

const isSlug = (s: string) => s.length <= SLUG_MAX && SLUG_RE.test(s);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isProvince = (s: string): s is ProvinceSlug => Object.hasOwn(PROVINCE_SLUGS, s);

/** The locale of a path: EN for `/en` and everything under `/en/`, else NL. */
export function localeOf(path: string): Locale {
  const pathname = path.split('?', 1)[0] ?? '';
  return pathname === '/en' || pathname.startsWith('/en/') ? 'en' : 'nl';
}

/** Resolves a request path (pathname plus query, no fragment). Never throws. */
export function routeOf(path: string): Resolved {
  const at = path.indexOf('?');
  const pathname = at === -1 ? path : path.slice(0, at);
  const search = at === -1 ? '' : path.slice(at);
  const locale = localeOf(pathname);
  const route = (r: Route): Resolved => ({ kind: 'route', route: r });
  if (pathname === '/en') return { kind: 'redirect', location: pathOf({ page: 'home', locale: 'en' }) };
  const rest = locale === 'en' ? pathname.slice(3) : pathname;
  if (rest.length > 1 && rest.endsWith('/')) {
    // `/musea/` → `/musea`. The Location is always our own canonical path, never request text, so
    // `//evil.example/` cannot become a protocol-relative redirect. A scan, not `/\/+$/`: that regex
    // is quadratic on `/////…/x/` and would stall the single-threaded `ssr` on one request.
    let end = pathname.length;
    while (end > 0 && pathname.charCodeAt(end - 1) === 0x2f) end--;
    const target = routeOf(`${pathname.slice(0, end)}${search}`);
    if (target.kind === 'route' && target.route.page !== 'not_found' && target.route.page !== 'home') {
      return { kind: 'redirect', location: pathOf(target.route) };
    }
    return route({ page: 'not_found', locale });
  }
  if (rest === '/') return route({ page: 'home', locale });
  if (!rest.startsWith('/')) return route({ page: 'not_found', locale });
  const parts = rest.slice(1).split('/');
  const [first = '', second, ...more] = parts;
  // The one three-segment form: `/musea/<slug>/reviews`. Every other path of three or more is a 404.
  if (
    more.length === 1 &&
    more[0] === SEGMENT.reviews[locale] &&
    first === SEGMENT.museums[locale] &&
    second !== undefined
  ) {
    return isSlug(second)
      ? route({ page: 'museum-reviews', locale, slug: second })
      : route({ page: 'not_found', locale });
  }
  if (more.length > 0) return route({ page: 'not_found', locale });
  if (second === undefined) {
    if (first === SEGMENT.museums[locale]) return route({ page: 'museums', locale, query: keep(search, KEPT.museums) });
    if (first === SEGMENT.map[locale]) {
      const museum = new URLSearchParams(search).get('museum');
      const query = keep(search, KEPT.map);
      return route(
        museum !== null && isSlug(museum) ? { page: 'map', locale, query, museum } : { page: 'map', locale, query },
      );
    }
    if (first === SEGMENT.search[locale]) return route({ page: 'search', locale, query: keep(search, KEPT.search) });
    if (first === SEGMENT.report[locale]) return route({ page: 'report', locale, item: reportItemOf(search) });
    if (first === SEGMENT.appeal[locale]) return route({ page: 'appeal', locale });
    const doc = find(LEGAL, locale, first);
    if (doc !== undefined) return route({ page: 'legal', locale, doc });
    const app = find(SHELL, locale, first);
    if (app !== undefined) return route({ page: 'shell', locale, app });
    return route({ page: 'not_found', locale });
  }
  if (first === SEGMENT.museums[locale] && isSlug(second)) return route({ page: 'museum', locale, slug: second });
  if (first === SEGMENT.province[locale] && isProvince(second)) {
    return route({ page: 'province', locale, province: second, query: keep(search, KEPT.province) });
  }
  if (first === SEGMENT.reviews[locale] && UUID_RE.test(second)) return route({ page: 'review', locale, id: second });
  if (first === SEGMENT.profile[locale] && HANDLE_RE.test(second))
    return route({ page: 'profile', locale, handle: second });
  return route({ page: 'not_found', locale });
}

/** The canonical path of a route; `routeOf(pathOf(r))` is `r` again. `not_found` maps to the home path. */
export function pathOf(route: Route): string {
  const { locale } = route;
  const prefix = locale === 'en' ? '/en' : '';
  const withQuery = (path: string, query: string) => (query === '' ? path : `${path}?${query}`);
  switch (route.page) {
    case 'home':
    case 'not_found':
      return `${prefix}/`;
    case 'museums':
      return withQuery(`${prefix}/${SEGMENT.museums[locale]}`, route.query);
    case 'museum':
      return `${prefix}/${SEGMENT.museums[locale]}/${route.slug}`;
    case 'museum-reviews':
      return `${prefix}/${SEGMENT.museums[locale]}/${route.slug}/${SEGMENT.reviews[locale]}`;
    case 'review':
      return `${prefix}/${SEGMENT.reviews[locale]}/${route.id}`;
    case 'province':
      return withQuery(`${prefix}/${SEGMENT.province[locale]}/${route.province}`, route.query);
    case 'search':
      return withQuery(`${prefix}/${SEGMENT.search[locale]}`, route.query);
    case 'map':
      return withQuery(
        `${prefix}/${SEGMENT.map[locale]}`,
        route.museum === undefined
          ? route.query
          : `${route.query === '' ? '' : `${route.query}&`}museum=${route.museum}`,
      );
    case 'legal':
      return `${prefix}/${LEGAL[route.doc][locale]}`;
    case 'shell':
      return `${prefix}/${SHELL[route.app][locale]}`;
    case 'profile':
      return `${prefix}/${SEGMENT.profile[locale]}/${route.handle}`;
    case 'report':
      return withQuery(
        `${prefix}/${SEGMENT.report[locale]}`,
        route.item === '' ? '' : new URLSearchParams({ item: route.item }).toString(),
      );
    case 'appeal':
      return `${prefix}/${SEGMENT.appeal[locale]}`;
  }
}

/** The same page in the other language. */
export const inLocale = (route: Route, locale: Locale): Route => ({ ...route, locale });

/** The `/api/v1` paths behind the pages; also the TanStack Query keys (A§15.1). */
export const apiPath = {
  provinces: '/api/v1/provinces',
  mkList: '/api/v1/mk-list',
  museum: (slug: string) => `/api/v1/museums/${slug}`,
  museums: (query: string) => (query === '' ? '/api/v1/museums' : `/api/v1/museums?${query}`),
  /** The map's points: the list's filters without the paging and sorting parameters. */
  points: (query: string) => {
    const points = keep(query === '' ? '' : `?${query}`, POINTS);
    return points === '' ? '/api/v1/museums/points' : `/api/v1/museums/points?${points}`;
  },
  near: (lat: string, lon: string) => `/api/v1/museums/near?lat=${lat}&lon=${lon}`,
  /** A public profile with the first page of each public list (P2c). */
  user: (handle: string) => `/api/v1/users/${handle}`,
  /** A museum's reviews, newest first (P3a); `?cursor=` pages it. */
  museumReviews: (slug: string) => `/api/v1/museums/${slug}/reviews`,
  /** The museum page's two newest reviews (P3g): its own key, so the full list's key stays the reviews page's. */
  museumReviewsLatest: (slug: string) => `/api/v1/museums/${slug}/reviews?limit=2`,
  review: (id: string) => `/api/v1/reviews/${id}`,
  /** A member's public reviews, newest first (P3a). */
  userReviews: (handle: string) => `/api/v1/users/${handle}/reviews`,
  /** The home page's three newest reviews of active members, each at least a day old (P3j). */
  recentReviews: '/api/v1/reviews/recent',
};

/** The province list query: the province first, then the kept parameters. */
export function provinceQuery(route: Extract<Route, { page: 'province' }>): string {
  const query = new URLSearchParams({ province: PROVINCE_SLUGS[route.province] });
  for (const [name, value] of new URLSearchParams(route.query)) query.set(name, value);
  return query.toString();
}

/** What a page needs, in a fixed order: `mjk-state` holds these keys in this order. */
export function apiPathsOf(route: Route): readonly string[] {
  switch (route.page) {
    case 'home':
      return [apiPath.provinces, apiPath.mkList, apiPath.recentReviews];
    case 'museums':
    case 'map':
      return [apiPath.museums(route.query), apiPath.provinces];
    case 'museum':
      return [apiPath.museum(route.slug), apiPath.museumReviewsLatest(route.slug)];
    case 'museum-reviews':
      return [apiPath.museum(route.slug), apiPath.museumReviews(route.slug)];
    case 'review':
      return [apiPath.review(route.id)];
    case 'province':
      return [apiPath.provinces, apiPath.museums(provinceQuery(route))];
    case 'search':
      return new URLSearchParams(route.query).has('q') ? [apiPath.museums(route.query), apiPath.provinces] : [];
    case 'profile':
      return [apiPath.user(route.handle), apiPath.userReviews(route.handle)];
    default:
      return [];
  }
}

/** The filter parameters, in the order the chips and the filter form list them. */
export const FILTER_PARAMS = ['q', 'province', 'municipality', 'category', 'mk', 'min_rating', 'kid_friendly'] as const;
export type FilterParam = (typeof FILTER_PARAMS)[number];

export type ListRoute = Extract<Route, { page: 'museums' | 'map' | 'province' | 'search' }>;

/** The same page with the query edited by `edit`, rebuilt in the page's canonical `KEPT` order. */
function withEdit(route: ListRoute, edit: (query: URLSearchParams) => void): string {
  const query = new URLSearchParams(route.query);
  edit(query);
  const kept = keep(`?${query}`, KEPT[route.page]);
  // `museum` is a one-shot entry (P3i): no list link carries it.
  return pathOf(route.page === 'map' ? { page: 'map', locale: route.locale, query: kept } : { ...route, query: kept });
}

/** One removable chip per active filter of a list page; its `href` drops that filter and `cursor`. `q` of a search page is the page, not a chip. */
export function chipsOf(route: ListRoute): { param: FilterParam; value: string; href: string }[] {
  const query = new URLSearchParams(route.query);
  const kept: readonly string[] = KEPT[route.page];
  return FILTER_PARAMS.flatMap((param) => {
    const value = query.get(param);
    if (value === null || !kept.includes(param) || (route.page === 'search' && param === 'q')) return [];
    return [
      {
        param,
        value,
        href: withEdit(route, (q) => {
          q.delete(param);
          q.delete('cursor');
        }),
      },
    ];
  });
}

/** The rank (default, no `sort`) and name links of a list page, and which one is current; null with `q` and on search. */
export function sortHrefs(route: ListRoute): { rank: string; name: string; current: 'rank' | 'name' } | null {
  const query = new URLSearchParams(route.query);
  if (route.page === 'search' || query.has('q')) return null;
  return {
    rank: withEdit(route, (q) => {
      q.delete('sort');
      q.delete('cursor');
    }),
    name: withEdit(route, (q) => {
      q.set('sort', 'name');
      q.delete('cursor');
    }),
    current: query.get('sort') === 'name' ? 'name' : 'rank',
  };
}

/** The page with only its own preset: the bare path, or `q` alone on a search page. */
export function clearHref(route: ListRoute): string {
  return withEdit(route, (q) => {
    for (const name of [...q.keys()]) if (route.page !== 'search' || name !== 'q') q.delete(name);
  });
}

/** The same page with `cursor` set, or removed (null: the first page). */
export function pageHref(route: ListRoute, cursor: string | null): string {
  return withEdit(route, (q) => {
    if (cursor === null) q.delete('cursor');
    else q.set('cursor', cursor);
  });
}
