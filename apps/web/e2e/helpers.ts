import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { type APIRequestContext, type Browser, expect, type Page } from '@playwright/test';
import { watchPage } from './fixtures.ts';

// Shared by the page specs. UI text is read from the message files (never hard-coded), so a copy change
// cannot make a spec drift. stack.sh runs Playwright from apps/web.

export type Locale = 'nl' | 'en';
export const messages = (locale: Locale): Record<string, string> =>
  JSON.parse(readFileSync(join(process.cwd(), 'messages', `${locale}.json`), 'utf8'));

export const LOCALES: Locale[] = ['nl', 'en'];
export const museumPath = (locale: Locale, slug: string) =>
  locale === 'en' ? `/en/museums/${slug}` : `/musea/${slug}`;
export const HOSTILE_SLUG = 'hostile-museum-zwolle';

export type Detail = {
  slug: string;
  name: string;
  name_en: string | null;
  street: string | null;
  province_code: string | null;
  place: string | null;
  museumkaart_status: 'participating' | 'left' | 'unknown';
  description_nl: string | null;
  description_en: string | null;
};

export const museumDetail = async (request: APIRequestContext, slug: string): Promise<Detail> => {
  const res = await request.get(`/api/v1/museums/${slug}`);
  if (!res.ok()) throw new Error(`museum ${slug}: ${res.status()}`);
  return (await res.json()) as Detail;
};

/** A seeded museum (never the hostile one) with a street and the Museumkaart, found through the API. */
export const normalMuseum = async (request: APIRequestContext): Promise<Detail> => {
  const list = (await (await request.get('/api/v1/museums?limit=50')).json()) as { items: { slug: string }[] };
  for (const { slug } of list.items) {
    if (slug === HOSTILE_SLUG) continue;
    const d = await museumDetail(request, slug);
    if (d.street !== null && d.province_code !== null && d.museumkaart_status === 'participating') return d;
  }
  throw new Error('no seeded museum with a street and the Museumkaart');
};

export const mkWord = (msg: Record<string, string>, status: Detail['museumkaart_status']) =>
  msg[{ participating: 'mk_participating', left: 'mk_left', unknown: 'mk_unknown' }[status]] as string;

/** The URL of each page kind, per locale. */
export const pageKinds = (locale: Locale, slug: string): Record<string, string> => {
  const en = locale === 'en';
  const p = (nl: string, e: string) => (en ? `/en/${e}` : `/${nl}`);
  return {
    home: en ? '/en/' : '/',
    list: p('musea', 'museums'),
    province: p('provincie/utrecht', 'province/utrecht'),
    museum: museumPath(locale, slug),
    search: `${p('zoeken', 'search')}?q=museum`,
    map: p('kaart', 'map'),
    legal: p('privacy', 'privacy'),
    about: p('over', 'about'),
    shell: p('paspoort', 'passport'),
  };
};

export const mapPath = (locale: Locale, query = '') => `${locale === 'en' ? '/en/map' : '/kaart'}${query}`;

/** One NL message by key, for the specs that click and read the screens. */
export const t = (key: string): string => messages('nl')[key] as string;

/**
 * The mail sink (deploy/e2e/mail-sink.mjs, Lettermint's stand-in) as the specs read it: the 6-digit code of the
 * next mail to `to`. Each call waits for a mail newer than the last one it returned, so the second sign-in of an
 * address never reads the first one's code. The runner asks, not the page: no page request leaves the host.
 */
export function mailbox(request: APIRequestContext, to: string) {
  const url = process.env.E2E_MAIL_URL;
  if (!url) throw new Error('E2E_MAIL_URL is required: run deploy/e2e/stack.sh');
  let seen = 0;
  return {
    /** Counts the mails `to` already has as seen: for an address that signed in before, so no stale code is read. */
    async reset(): Promise<void> {
      const res = await request.get(`${url}/messages`, { params: { to } });
      seen = ((await res.json()) as unknown[]).length;
    },
    async code(): Promise<string> {
      let code = '';
      await expect
        .poll(
          async () => {
            const res = await request.get(`${url}/messages`, { params: { to } });
            const list = (await res.json()) as { text: string }[];
            if (list.length <= seen) return '';
            seen = list.length;
            code = /\b(\d{6})\b/.exec(list[0]?.text ?? '')?.[1] ?? '';
            return code;
          },
          { message: 'a mail with a code', timeout: 30_000 },
        )
        .toMatch(/^\d{6}$/);
      return code;
    },
    /** The text of the next mail to `to` (newer than the last one `code()` or `text()` returned). */
    async text(): Promise<string> {
      let text = '';
      await expect
        .poll(
          async () => {
            const res = await request.get(`${url}/messages`, { params: { to } });
            const list = (await res.json()) as { text: string }[];
            if (list.length <= seen) return '';
            seen = list.length;
            text = list[0]?.text ?? '';
            return text;
          },
          { message: 'a mail', timeout: 30_000 },
        )
        .not.toBe('');
      return text;
    },
  };
}

/** Opens the map page and waits for the lazy chunk, the tiles and the points: `data-map-state="ready"`. */
export async function openMap(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.locator('#museum-map')).toHaveAttribute('data-map-state', 'ready', { timeout: 30_000 });
}

// ---- P3c PR 2: the admin host and the members the admin specs make --------------------------------------------------

export const PUBLIC_URL = 'https://mjk.test';
export const ADMIN_URL = 'https://admin.mjk.test';
export const MEDIA_URL = 'https://media.mjk.test';

/** The A§15.6 admin CSP (deploy/web/Caddyfile `admin_headers`, deploy/e2e/caddy-cases.mjs `ADMIN_CSP`). */
export const ADMIN_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https://media.mjk.test; connect-src 'self'; worker-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
/** What a preview of a pending photo keeps instead (the api's own CSP; Caddy's sibling block leaves it). */
export const PREVIEW_CSP = "default-src 'none'; sandbox";
export const PREVIEW_PATH = /^\/api\/admin\/media\/[0-9a-f-]{36}\/preview$/;

/** One owner per engine: stack.sh made owner_chromium an admin and owner_webkit a moderator; the Access JWTs are theirs. */
const OWNERS = {
  chromium: { jwt: process.env.E2E_ACCESS_JWT_CHROMIUM, role: 'role_admin' },
  webkit: { jwt: process.env.E2E_ACCESS_JWT_WEBKIT, role: 'role_moderator' },
} as const;

export function owner(browserName: string) {
  const o = OWNERS[browserName as keyof typeof OWNERS];
  if (!o?.jwt) throw new Error('E2E_ACCESS_JWT_CHROMIUM and _WEBKIT are required: run deploy/e2e/stack.sh');
  return { jwt: o.jwt, role: o.role, handle: `owner_${browserName}`, email: `owner-${browserName}@mjk.test` };
}

/** Every response of `host` the page gets, with its headers (read when it arrives). */
export function watchResponses(page: Page, host: string) {
  const seen: { url: URL; status: number; headers: Record<string, string> }[] = [];
  const pending: Promise<void>[] = [];
  page.on('response', (r) => {
    const url = new URL(r.url());
    if (url.host !== host) return;
    pending.push(
      r.allHeaders().then(
        (headers) => void seen.push({ url, status: r.status(), headers }),
        () => undefined, // a response the page abandoned has no headers to read
      ),
    );
  });
  return {
    async all() {
      await Promise.all(pending);
      return seen;
    },
  };
}

/** What is wrong with the admin-host responses: each carries the admin CSP (a preview its sandbox CSP) and the rest. */
export function adminHeaderFindings(seen: { url: URL; status: number; headers: Record<string, string> }[]): string[] {
  const findings: string[] = [];
  for (const { url, status, headers } of seen) {
    const want = {
      'content-security-policy': PREVIEW_PATH.test(url.pathname) ? PREVIEW_CSP : ADMIN_CSP,
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
      'referrer-policy': 'no-referrer',
    };
    for (const [name, value] of Object.entries(want))
      if (headers[name] !== value) findings.push(`${status} ${url.pathname} ${name}: ${headers[name] ?? '(none)'}`);
  }
  return findings;
}

/**
 * The admin page signed in as this engine's owner, on the page's context. The owner's mailed sign-in is rationed (3 code
 * requests per 15 minutes per address and host), so one spec signs in under a lock and writes the session
 * (`storageState`) to a file that the others load: both admin specs of a pass share one sign-in. `patienceMs`
 * waits that long for another spec's session before signing in itself (a spec that need not be first).
 */
export async function adminSignedIn(
  page: Page,
  request: APIRequestContext,
  browserName: string,
  patienceMs = 0,
): Promise<void> {
  const o = owner(browserName);
  await page.setExtraHTTPHeaders({ 'cf-access-jwt-assertion': o.jwt });
  const ctx = page.context();
  const state = join(tmpdir(), `mjk-e2e-admin-${browserName}.json`);
  const lock = `${state}.lock`;
  const loadState = async (): Promise<boolean> => {
    if (!existsSync(state)) return false;
    try {
      const saved = JSON.parse(readFileSync(state, 'utf8')) as { cookies: Parameters<typeof ctx.addCookies>[0] };
      await ctx.addCookies(saved.cookies);
      const me = await ctx.request.get(`${ADMIN_URL}/api/admin/me`, { headers: { 'cf-access-jwt-assertion': o.jwt } });
      return me.ok();
    } catch {
      return false; // half written, or a session the api no longer knows
    }
  };

  for (const end = Date.now() + patienceMs; Date.now() < end && !(await loadState()); ) await page.waitForTimeout(1000);
  if (await loadState()) return;

  // The lock is a directory (mkdir is atomic); one older than two minutes was left by a worker that died.
  for (let tries = 0; ; tries++) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      if (tries > 240) throw new Error('the admin sign-in lock is held');
      try {
        if (Date.now() - statSync(lock).mtimeMs > 120_000) rmSync(lock, { recursive: true, force: true });
      } catch {
        // released meanwhile
      }
      await page.waitForTimeout(500);
    }
  }
  try {
    if (await loadState()) return; // the spec that held the lock has signed in
    const signedIn = t('admin_signed_in').replace('{handle}', o.handle).replace('{role}', t(o.role));
    for (let attempt = 1; ; attempt++) {
      // The owner signed in before (admin-auth.spec): the helper never reads its old mails.
      await signInWithCode(page, request, o.email, `${ADMIN_URL}/`);
      const ok = await page
        .getByText(signedIn)
        .waitFor({ timeout: 15_000 })
        .then(
          () => true,
          () => false,
        );
      if (ok) break;
      if (attempt === 2) throw new Error('the admin sign-in failed twice');
    }
    writeFileSync(`${state}.tmp`, JSON.stringify(await ctx.storageState()));
    renameSync(`${state}.tmp`, state);
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** A fresh browser context on the public host, apart from the admin page (the two hosts' cookies never meet). */
export const publicContext = (browser: Browser) => browser.newContext({ baseURL: PUBLIC_URL, ignoreHTTPSErrors: true });

/** The guard's checks (fixtures.ts `watchPage`) on a page of a `publicContext`; call `check()` at the end of the test. */
export const watchPublic = (page: Page, browserName: string, allowedConsole: RegExp[] = []) =>
  watchPage(page, { baseURL: PUBLIC_URL, webkit: browserName === 'webkit', allowedConsole });

/**
 * Signs in by email code on the sign-in card (P3j: one email field, found by its label): fills the address, waits for
 * the ALTCHA, sends, reads the mailed code and verifies. `url` is the sign-in page (the admin host's root for an admin);
 * null when the page is already on it (in-page navigation: a full load would abort a fetch, which WebKit logs). The
 * caller checks where it lands. Mails the address already had count as seen, so a second sign-in reads its own code.
 */
export async function signInWithCode(
  page: Page,
  request: APIRequestContext,
  email: string,
  url: string | null = '/inloggen',
) {
  const mail = mailbox(request, email);
  if (url !== null) await page.goto(url);
  await page.getByLabel(t('field_email'), { exact: true }).fill(email);
  const send = page.getByRole('button', { name: t('action_send_code') });
  await expect(send).toBeEnabled({ timeout: 30_000 }); // the ALTCHA proof of work has solved
  await mail.reset();
  await send.click();
  await page.getByLabel(t('field_code')).fill(await mail.code());
  await page.getByRole('button', { name: t('action_verify'), exact: true }).click();
}

/**
 * A public sign-in lands on the passport (P3j); this goes on to the account page through the header, in the page (a
 * full load would abort the passport's fetches, which WebKit logs).
 */
export async function openAccount(page: Page) {
  await expect(page).toHaveURL(/\/paspoort$/);
  await page
    .getByRole('banner')
    .getByRole('link', { name: t('nav_account') })
    .click();
  await expect(page).toHaveURL(/\/account$/);
}

/**
 * A new member through the invite (E2E_INVITE; 10 uses a stack): signs up with its own address, so no spec that
 * signs in later reads this member's code. Ends on /welkom with the museums loaded.
 */
export async function signUpMember(page: Page, request: APIRequestContext, handle: string): Promise<string> {
  const invite = process.env.E2E_INVITE;
  if (!invite) throw new Error('E2E_INVITE is required: run deploy/e2e/stack.sh');
  const email = `${handle}@mjk.test`;
  const name = `E2E ${handle}`;
  await page.goto(`/inloggen#uitnodiging=${invite}`);
  await expect(page.getByLabel(t('field_invite'))).toHaveValue(invite);
  await page.getByLabel(t('field_email'), { exact: true }).fill(email);
  await page.getByLabel(t('field_handle'), { exact: true }).fill(handle);
  await page.getByLabel(t('field_display_name'), { exact: true }).fill(name);
  await page.getByLabel(t('auth_age')).check();
  await page.getByLabel(t('auth_terms_agree')).check();
  const signUp = page.getByRole('button', { name: t('action_signup') });
  await expect(signUp).toBeEnabled({ timeout: 30_000 }); // the ALTCHA proof of work has solved
  await signUp.click();
  await page.getByLabel(t('field_code')).fill(await mailbox(request, email).code());
  await page.getByRole('button', { name: t('action_verify'), exact: true }).click();
  await expect(page).toHaveURL(/\/welkom$/);
  await expect(page.locator('input[name="museum"]').first()).toBeVisible();
  return name;
}

/**
 * On a museum page: logs a visit in one tap ("Ik ben hier geweest": a member who has just signed up has none) and opens
 * the review form from the panel that answers, as review-prompt.spec does.
 */
export async function openReviewForm(page: Page, slug: string) {
  await page.goto(museumPath('nl', slug));
  await page.getByRole('button', { name: t('marks_visit_one') }).click();
  await page.getByRole('button', { name: t('marks_visit_review') }).click();
  const form = page.locator('form.review-form');
  await expect(form).toBeVisible();
  return form;
}

/** A real 1200 x 800 grey PNG, a few KB; every `seed` is another picture (so no two photos are the same file). */
export function testPhoto(seed: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1200, 0);
  ihdr.writeUInt32BE(800, 4);
  ihdr[8] = 8; // 8-bit grey
  const rows = Array.from({ length: 800 }, (_, y) =>
    Buffer.concat([Buffer.from([0]), Buffer.alloc(1200, (Math.floor((y * 255) / 800) + 17 * seed) % 256)]),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- P3c PR 3: the curation and report specs -----------------------------------------------------------------------

/** The two seeded museums the photo specs and admin-flows.spec read the photo policy of: never changed here. */
const POLICY_MUSEUMS = ['scheepvaartmuseum-bergen-op-zoom', 'beeldhouwkunstmuseum-woerden'];

/**
 * Four museums only these specs touch, found through the public API: the first by name that are not the hostile or a
 * photo museum, have no rating (so no review spec reads them) and whose name no neighbour shares (the admin search then
 * has one link of that name). The name order never moves, whatever other specs review. Index 0 and 1 are the two
 * engines' report museums, 2 is the curation spec's, 3 is where review-prompt.spec logs its one-step visit (a member's
 * own visit, so both engines may use it; a review there ranks it after the first three at most, never among them).
 */
export async function spareMuseums(request: APIRequestContext): Promise<{ slug: string; name: string }[]> {
  const list = (await (await request.get(`${PUBLIC_URL}/api/v1/museums?sort=name&limit=50`)).json()) as {
    items: { slug: string; name: string; rating_count: number }[];
  };
  const spare = list.items.filter(
    (m, i, all) =>
      m.slug !== HOSTILE_SLUG &&
      !POLICY_MUSEUMS.includes(m.slug) &&
      m.rating_count === 0 &&
      all[i - 1]?.name !== m.name &&
      all[i + 1]?.name !== m.name,
  );
  if (spare.length < 4) throw new Error('fewer than four spare museums in the first 50 by name');
  return spare.slice(0, 4);
}

/** A museum's public detail (the API a fresh page load reads), for the fields the museum page does not print. */
export const publicDetail = async (request: APIRequestContext, slug: string) =>
  (await (await request.get(`${PUBLIC_URL}/api/v1/museums/${slug}`)).json()) as {
    admission_adult_cents: number | null;
    photo_policy: 'allowed' | 'no_flash' | 'forbidden' | 'unknown';
  };

export const TAP = 44;
export const PHONE = { width: 390, height: 844 };
export const LAPTOP = { width: 1280, height: 720 };

type Box = { text: string; width: number; height: number };

/**
 * The visible tap targets inside `scope`: buttons, text-like form controls, `summary` and stand-alone links (a link
 * that is all of its block's text; one inside running text is exempt). Checkboxes and radios are their labels' business.
 */
export async function targetsIn(page: Page, scope: string): Promise<Box[]> {
  return page.evaluate((sel) => {
    const out: Box[] = [];
    const targets = document.querySelectorAll(
      `${sel} :is(button, a, summary, select, textarea, input:not([type="hidden"], [type="checkbox"], [type="radio"]))`,
    );
    for (const el of targets) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || !el.checkVisibility()) continue;
      if (r.right <= 0) continue; // off-screen to the left: the sign-up's honeypot (.hp), never a target
      const own = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      const block = (el.parentElement?.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (el.tagName === 'A' && block !== own) continue; // a link inside running text
      out.push({ text: own.slice(0, 30) || el.tagName, width: r.width, height: r.height });
    }
    return out;
  }, scope);
}

/** No sideways scroll and every target of `scope` 44 px or more, at a phone's and a laptop's width. */
export async function expectFits(page: Page, scope: string, where: string): Promise<void> {
  const before = page.viewportSize();
  for (const size of [PHONE, LAPTOP]) {
    await page.setViewportSize(size);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(wide, `${where} at ${size.width}: scrolls sideways`).toBe(false);
    const list = await targetsIn(page, scope);
    expect(list.length, `${where} at ${size.width}: some targets`).toBeGreaterThan(0);
    for (const b of list) {
      expect(b.width, `${where} at ${size.width}: "${b.text}" width`).toBeGreaterThanOrEqual(TAP - 0.01);
      expect(b.height, `${where} at ${size.width}: "${b.text}" height`).toBeGreaterThanOrEqual(TAP - 0.01);
    }
  }
  if (before) await page.setViewportSize(before);
}

// ---- P3i: the map's specs share these -----------------------------------------------------------------------------

export type Point = {
  slug: string;
  name: string;
  name_en: string | null;
  lat: number;
  lon: number;
  museumkaart_status: 'participating' | 'left' | 'unknown';
};

export const mapPoints = async (request: APIRequestContext) =>
  ((await (await request.get('/api/v1/museums/points')).json()) as { items: Point[] }).items;

/** The rendered clusters and single museums, de-duplicated (a feature may come back once per tile), in canvas CSS px. */
export const rendered = (page: Page) =>
  page.evaluate(() => {
    const map = (document.getElementById('museum-map') as { mjkMap?: import('maplibre-gl').Map }).mjkMap;
    if (map === undefined) throw new Error('no map');
    const out = new Map<string, { cluster: boolean; id: string | number; count: number; x: number; y: number }>();
    for (const f of map.queryRenderedFeatures({ layers: ['museum-clusters', 'museum-points'] })) {
      if (f.geometry.type !== 'Point') continue;
      const props = f.properties as { cluster_id?: number; point_count?: number; slug?: string };
      const cluster = typeof props.cluster_id === 'number';
      const id = cluster ? (props.cluster_id as number) : (props.slug as string);
      const [lon = 0, lat = 0] = f.geometry.coordinates;
      const at = map.project([lon, lat]);
      out.set(`${cluster}:${id}`, { cluster, id, count: props.point_count ?? 1, x: at.x, y: at.y });
    }
    return [...out.values()];
  });

export const zoomOf = (page: Page) =>
  page.evaluate(() =>
    (document.getElementById('museum-map') as unknown as { mjkMap: import('maplibre-gl').Map }).mjkMap.getZoom(),
  );

/** Moves the map without animation and waits until it has drawn (idle). */
export const jumpTo = (page: Page, lon: number, lat: number, zoom: number) =>
  page.evaluate(
    ([lo, la, z]) =>
      new Promise<void>((resolve) => {
        const map = (document.getElementById('museum-map') as unknown as { mjkMap: import('maplibre-gl').Map }).mjkMap;
        map.once('idle', () => resolve());
        map.jumpTo({ center: [lo as number, la as number], zoom: z as number });
      }),
    [lon, lat, zoom],
  );

/** Museums with no other museum within `px` CSS px of them at zoom 15 (a candidate; check `rendered` after the jump). */
export function isolatedAt15(all: Point[], px = 90): Point[] {
  const world = 512 * 2 ** 15;
  const xy = all.map((p) => ({
    x: ((p.lon + 180) / 360) * world,
    y: (0.5 - Math.log(Math.tan(Math.PI / 4 + (p.lat * Math.PI) / 360)) / (2 * Math.PI)) * world,
  }));
  return all.filter((_, i) => {
    const a = xy[i] as { x: number; y: number };
    return xy.every((b, j) => i === j || Math.hypot(a.x - b.x, a.y - b.y) > px);
  });
}

/** The boxes of what sits over the map (its controls, the legend, the card) in the canvas's CSS px. */
export const overlays = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.querySelector('#museum-map canvas');
    if (canvas === null) throw new Error('no canvas');
    const c = canvas.getBoundingClientRect();
    return [
      '.maplibregl-ctrl-top-right',
      '.maplibregl-ctrl-top-left',
      '#museum-map-legend',
      '#museum-map-card',
    ].flatMap((sel) => {
      const el = document.querySelector(sel);
      if (el === null) return [];
      const r = el.getBoundingClientRect();
      return [{ sel, left: r.left - c.left, top: r.top - c.top, right: r.right - c.left, bottom: r.bottom - c.top }];
    });
  });

/** An isolated museum (optionally of one status, with an English name) that `rendered` also shows alone at zoom 15. */
export async function findIsolated(page: Page, all: Point[], want: (p: Point) => boolean): Promise<Point> {
  const shared = new Map<string, number>();
  for (const p of all) shared.set(`${p.lat},${p.lon}`, (shared.get(`${p.lat},${p.lon}`) ?? 0) + 1);
  const candidates = isolatedAt15(all).filter((p) => want(p) && shared.get(`${p.lat},${p.lon}`) === 1);
  for (const p of candidates.slice(0, 12)) {
    await jumpTo(page, p.lon, p.lat, 15);
    const near = await rendered(page);
    const me = near.find((f) => f.id === p.slug);
    if (me !== undefined && near.every((f) => f === me || Math.hypot(f.x - me.x, f.y - me.y) > 60)) return p;
  }
  throw new Error('no isolated museum at zoom 15');
}
