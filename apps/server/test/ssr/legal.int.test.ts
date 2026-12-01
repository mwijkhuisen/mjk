import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../../src/db/kysely.ts';
import { createPool } from '../../src/db/pool.ts';
import { silentLogger } from '../../src/lib/log.ts';
import { createSsrApp } from '../../src/ssr/app.ts';
import { loadBundle } from '../../src/ssr/bundle.ts';
import { inProcessApi } from '../../src/ssr/server.ts';
import { createMigratedDb, type TestDb } from '../db.ts';
import { type SeededCatalogue, seedCatalogue } from '../seed-catalogue.ts';

// P1e criterion 5: /privacy and /contact exist in NL and EN, carry the config's controller and email escaped, and
// every page's footer links to both. No `style=` anywhere (ADR-0009). P3d replaced the interim privacy page: its
// anchored sections, through the real SSR bundle (apps/web/test/legal.test.tsx checks their order and contents).

const CONTROLLER = `A&B <script>alert("x")</script> 'Beheer'`;
const EMAIL = 'info+x&y@mjk.test';
let tdb: TestDb;
let cat: SeededCatalogue;
let db: Db;
let app: ReturnType<typeof createSsrApp>;

beforeAll(async () => {
  tdb = await createMigratedDb();
  cat = await seedCatalogue(tdb);
  const bundle = await loadBundle();
  if (typeof bundle === 'string') throw new Error(`the web build is ${bundle}`);
  const pool = createPool('mjk_ssr', { DATABASE_URL: tdb.urls.mjk_ssr }, { max: 4, statementTimeoutMs: 5000 });
  if (typeof pool === 'string') throw new Error(pool);
  db = createDb(pool);
  const config = { brand: 'Testmerk', domain: 'mjk.test', controller: CONTROLLER, contactEmail: EMAIL };
  app = createSsrApp({ bundle, fetchApi: inProcessApi(db, silentLogger), db, config, logger: silentLogger });
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await tdb?.drop();
});

const messages = (l: 'nl' | 'en'): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../../../web/messages/${l}.json`, import.meta.url), 'utf8'));

const get = async (path: string) => {
  const r = await app.request(`http://mjk.test${path}`);
  return { status: r.status, html: await r.text() };
};
const footer = (html: string) => /<footer\b[^>]*>(.*?)<\/footer>/s.exec(html)?.[1] ?? '';
const main = (html: string) => /<main\b[^>]*>(.*?)<\/main>/s.exec(html)?.[1] ?? '';
const escaped = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

describe.each([
  ['nl', '/privacy', '/contact'],
  ['en', '/en/privacy', '/en/contact'],
] as const)('the legal pages in %s', (l, privacy, contact) => {
  const msg = messages(l);
  // Paraglide message with a {controller} parameter, as the page renders it (text, escaped by React).
  const withController = (key: string) => escaped(msg[key]?.replace('{controller}', CONTROLLER) ?? '');

  it('privacy renders every section, the escaped controller and the email', async () => {
    const { status, html } = await get(privacy);
    expect(status).toBe(200);
    const body = main(html);
    for (const key of [
      'legal_concept',
      'privacy_intro',
      'privacy_h_controller',
      'privacy_h_purposes',
      'privacy_h_recipients',
      'privacy_h_transfers',
      'privacy_h_retention',
      'privacy_h_rights',
      'privacy_h_deletion',
      'privacy_h_lost',
      'privacy_h_complaint',
      'privacy_h_cookies',
      'privacy_h_age',
      'privacy_h_changes',
      'privacy_recipients_cloudflare',
      'privacy_cookies_cookie',
    ]) {
      expect(body, key).toContain(escaped(msg[key] as string));
    }
    for (const id of ['controller', 'purposes', 'recipients', 'transfers', 'retention', 'rights', 'cookies'])
      expect(body).toContain(`id="${id}"`);
    expect(body.indexOf('Cloudflare')).toBeLessThan(body.indexOf('Lettermint'));
    expect(body).toContain(withController('privacy_controller'));
    expect(body).toContain(`href="mailto:${escaped(EMAIL)}"`);
    expect(html).not.toContain('<script>alert');
  });

  it('contact renders the email, the operator and the not-affiliated line', async () => {
    const { status, html } = await get(contact);
    expect(status).toBe(200);
    const body = main(html);
    expect(body).toContain(escaped(msg.contact_lead as string));
    expect(body).toContain(`href="mailto:${escaped(EMAIL)}"`);
    expect(body).toContain(`>${escaped(EMAIL)}</a>`);
    expect(body).toContain(withController('contact_operator'));
    expect(body).toContain(escaped(msg.footer_not_affiliated as string));
    expect(html).not.toContain('<script>alert');
  });

  it('contact says what to mail about and that content is reported with the report link (P3c)', async () => {
    const body = main((await get(contact)).html);
    for (const key of ['contact_use_h', 'contact_use', 'contact_report_h', 'contact_report'])
      expect(body).toContain(escaped(msg[key] as string));
  });

  it('contact says we answer in Dutch and English, in words a reader sees (P3c review M4)', async () => {
    const body = main((await get(contact)).html);
    expect(body).toContain(escaped(msg.contact_languages as string));
    if (l === 'nl') expect(body).toMatch(/Nederlands of het Engels/);
    else expect(body).toMatch(/Dutch or English/);
  });

  it('the controller and email reach the client through the head, escaped', async () => {
    const { html } = await get(privacy);
    expect(html).toContain(`<meta name="mjk-controller" content="${escaped(CONTROLLER)}"`);
    expect(html).toContain(`<meta name="mjk-contact" content="${escaped(EMAIL)}"`);
  });

  it('has no style attribute or style element', async () => {
    for (const path of [privacy, contact]) {
      const { html } = await get(path);
      expect(html).not.toMatch(/\sstyle=/);
      expect(html).not.toContain('<style');
    }
  });
});

describe('every page footer links to /privacy and /contact', () => {
  const kinds: [string, string, string][] = [
    ['home', '/', '/en/'],
    ['list', '/musea', '/en/museums'],
    ['province', '/provincie/noord-holland', '/en/province/noord-holland'],
    ['museum', '/musea/@RIJKS', '/en/museums/@RIJKS'],
    ['search', '/zoeken', '/en/search'],
    ['map', '/kaart', '/en/map'],
    ['privacy', '/privacy', '/en/privacy'],
    ['contact', '/contact', '/en/contact'],
    ['terms', '/voorwaarden', '/en/terms'],
  ];
  it.each(
    kinds.flatMap(([n, nl, en]) => [
      [n, 'nl', nl, '/privacy', '/contact'] as const,
      [n, 'en', en, '/en/privacy', '/en/contact'] as const,
    ]),
  )('%s (%s)', async (_n, _l, path, privacy, contact) => {
    const { status, html } = await get(path.replace('@RIJKS', cat.named.rijksmuseum.slug));
    expect(status).toBe(200);
    expect(footer(html)).toContain(`href="${privacy}"`);
    expect(footer(html)).toContain(`href="${contact}"`);
  });
});

describe.each([
  ['nl', '/melden', '/bezwaar'],
  ['en', '/en/report', '/en/appeal'],
] as const)('the report and appeal pages in %s (P3c)', (l, report, appeal) => {
  const msg = messages(l);
  const item = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5b';

  it('serve 200, noindex, with the contact address and no inline style', async () => {
    for (const path of [`${report}?item=review:${item}`, report, appeal]) {
      const { status, html } = await get(path);
      expect(status).toBe(200);
      expect(html).toContain('<meta name="robots" content="noindex"');
      expect(html).not.toMatch(/\sstyle=/);
      expect(html).not.toContain('<style');
      expect(html).toContain(`href="mailto:${escaped(EMAIL)}"`);
    }
  });

  it('the report page holds the form for a well-formed item and none without one', async () => {
    const withItem = main((await get(`${report}?item=review:${item}`)).html);
    expect(withItem).toContain('<textarea');
    expect(withItem).toContain(escaped(msg.report_submit as string));
    const without = main((await get(report)).html);
    expect(without).not.toContain('<form');
    expect(without).toContain(escaped(msg.report_no_item as string));
  });

  it('the appeal page never holds a reference', async () => {
    const reference = 'B'.repeat(67);
    const { html } = await get(`${appeal}?reference=${reference}`);
    expect(html).not.toContain(reference);
    expect(main(html)).not.toContain('<form');
  });

  it('are not in sitemap.xml', async () => {
    const { status, html } = await get('/sitemap.xml');
    expect(status).toBe(200);
    for (const path of ['/melden', '/en/report', '/bezwaar', '/en/appeal']) expect(html).not.toContain(path);
  });
});
