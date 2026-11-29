import { GROUNDS, REPORT_CATEGORIES, Statement } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StatementView } from '../src/components/moderation/ModerationSection.tsx';
import { ConfigContext } from '../src/lib/config.ts';
import { RouterProvider } from '../src/lib/router.tsx';
import { routeOf } from '../src/lib/routes.ts';
import { setLocale } from '../src/paraglide/runtime.js';
import { Appeal } from '../src/routes/Appeal.tsx';
import { Report } from '../src/routes/Report.tsx';
import { REVIEW_ID } from './review-fixture.ts';

// P3c WP1.8: the report form, the appeal page and the member's statements, as the server renders them. The
// appeal reference lives in the URL fragment, so no server render can hold it; a statement's facts are text.

const config = { brand: 'T', controller: 'T', contactEmail: 'info@mjk.test', media: 'https://media.mjk.test' };
const REFERENCE = 'A'.repeat(67);

const page = (path: string, locale: 'nl' | 'en') => {
  setLocale(locale, { reload: false });
  const resolved = routeOf(path);
  if (resolved.kind !== 'route') throw new Error('redirect');
  const { route } = resolved;
  return renderToStaticMarkup(
    <ConfigContext value={config}>
      <RouterProvider initialPath={path}>
        {route.page === 'report' ? <Report route={route} /> : route.page === 'appeal' ? <Appeal route={route} /> : null}
      </RouterProvider>
    </ConfigContext>,
  );
};

describe('the report page', () => {
  const nl = page(`/melden?item=review:${REVIEW_ID}`, 'nl');

  it('has every category, in the order of the contract, and a choose line first', () => {
    const values = [...nl.matchAll(/<option value="([a-z_]*)"/g)].map((x) => x[1]);
    expect(values).toEqual(['', ...REPORT_CATEGORIES]);
    expect(nl).toContain('Auteursrecht');
    expect(nl).toContain('Seksueel misbruik van kinderen');
    expect(page(`/en/report?item=review:${REVIEW_ID}`, 'en')).toContain('Child sexual abuse');
  });

  it('names the item, links the review, and holds the explanation, name, email and good-faith fields', () => {
    expect(nl).toContain('Je meldt een review.');
    expect(nl).toContain(`href="/reviews/${REVIEW_ID}"`);
    expect(nl).toContain('<textarea');
    expect(nl).toContain('name="name"');
    expect(nl).toContain('type="email"');
    expect(nl).toContain('type="checkbox"');
    expect(nl).toContain('Verplicht, behalve bij een melding van seksueel misbruik van kinderen.');
  });

  it('shows the no-JavaScript line with the contact address and a submit that starts disabled', () => {
    expect(nl).toMatch(/<noscript>.*href="mailto:info@mjk\.test".*<\/noscript>/s);
    expect(nl).toMatch(/<button type="submit" class="button" disabled="">Melding versturen<\/button>/);
  });

  it('names a media item and a profile', () => {
    expect(page(`/melden?item=media:${REVIEW_ID}`, 'nl')).toContain('Je meldt een foto.');
    expect(page('/en/report?item=profile:anna_b', 'en')).toContain('@anna_b');
  });

  it.each(['/melden', '/melden?item=review:x', '/melden?item=profile:Bad', '/en/report'])(
    '%s has no form and says where the report link is',
    (path) => {
      const out = page(path, path.startsWith('/en') ? 'en' : 'nl');
      expect(out).not.toContain('<form');
      expect(out).not.toContain('<textarea');
      expect(out).toContain('href="mailto:info@mjk.test"');
    },
  );

  it('has no style attribute', () => {
    expect(nl).not.toContain('style=');
  });
});

describe('the appeal page', () => {
  it.each([
    ['/bezwaar', 'nl'],
    [`/bezwaar?ref=${REFERENCE}`, 'nl'],
    ['/en/appeal', 'en'],
  ] as const)('%s renders the heading and no reference, no form', (path, locale) => {
    const out = page(path, locale);
    expect(out).toContain(locale === 'nl' ? '<h1>Bezwaar maken</h1>' : '<h1>Appeal</h1>');
    expect(out).not.toContain(REFERENCE);
    expect(out).not.toContain('<form');
    expect(out).toMatch(/<noscript>.*mailto:info@mjk\.test.*<\/noscript>/s);
    expect(out).not.toContain('style=');
  });
});

describe('a statement in the account', () => {
  const statement = (over: Record<string, unknown> = {}) =>
    Statement.parse({
      id: '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5b',
      created_at: '2026-11-20T10:00:00.000Z',
      type: 'remove',
      target_kind: 'review',
      ground_kind: 'terms',
      ground_ref: 'spam',
      facts: 'De review was reclame.',
      automated: false,
      until: null,
      appeal: { reference: REFERENCE, until: '2027-05-20T10:00:00.000Z' },
      ...over,
    });
  const view = (s: Statement, locale: 'nl' | 'en' = 'nl') => {
    setLocale(locale, { reload: false });
    return renderToStaticMarkup(<StatementView statement={s} locale={locale} />);
  };

  it('shows the date, the action, the ground, the facts and the court line, with an appeal link while appeal is set', () => {
    const out = view(statement());
    expect(out).toContain('20 november 2026');
    expect(out).toContain('Verwijderd: review');
    expect(out).toContain('Voorwaarden van deze site: spam');
    expect(out).toContain('De review was reclame.');
    expect(out).toContain('Je kunt ook naar de rechter stappen.');
    // Owner N5: every statement says whether it was automated, "no" included.
    expect(out).toContain('door een mens genomen, zonder geautomatiseerde verwerking');
    expect(out).toContain(`href="/bezwaar#${REFERENCE}"`);
    expect(out).toContain('20 mei 2027');
    expect(view(statement(), 'en')).toContain(`href="/en/appeal#${REFERENCE}"`);
  });

  it('has no appeal link once appeal is null, and shows the end of a ban and automated processing', () => {
    const out = view(
      statement({ appeal: null, type: 'ban', target_kind: 'user', until: '2027-01-01T12:00:00.000Z', automated: true }),
    );
    expect(out).not.toContain('/bezwaar');
    expect(out).toContain('Geblokkeerd: account');
    expect(out).toContain('Tot 1 januari 2027');
    expect(out).toContain('Bij dit besluit is geautomatiseerde verwerking gebruikt.');
    expect(out).not.toContain('door een mens genomen');
  });

  it('renders facts as ONE text node: markup in them stays text', () => {
    const facts = '<script>alert(1)</script> <img src=x onerror=alert(2)>\nregel twee';
    const out = view(statement({ facts }));
    expect(out).not.toContain('<script>');
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(out).toContain('regel twee</dd>');
    expect(out).not.toContain('<br');
  });

  it('has a label in both languages for every ground', () => {
    for (const kind of ['law', 'terms'] as const)
      for (const ref of GROUNDS[kind]) {
        const s = statement({ ground_kind: kind, ground_ref: ref, appeal: null });
        for (const locale of ['nl', 'en'] as const) {
          expect(view(s, locale)).not.toMatch(/(niet opgegeven|not stated)/);
        }
      }
    expect(view(statement({ ground_ref: 'something_new' }))).toContain('niet opgegeven');
  });
});
