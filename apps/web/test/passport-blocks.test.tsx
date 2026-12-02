import { readFileSync } from 'node:fs';
import type { Progress, PublicSavingsYear, SavingsYear } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProgressSummary, ProvinceGrid } from '../src/components/passport/ProgressSummary.tsx';
import { PublicSavings, Savings, signedMoney } from '../src/components/passport/Savings.tsx';
import { RouterProvider } from '../src/lib/router.tsx';
import type { Locale } from '../src/lib/routes.ts';
import { setLocale } from '../src/paraglide/runtime.js';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const nbsp = (s: string) => s.replace(/\s/g, ' ');

const progress = (over: Partial<Progress> = {}): Progress => ({
  list: {
    published_on: '2026-11-05',
    n: 512,
    visited: 37,
    provinces: [
      { code: 'NL-NH', n: 80, visited: 9 },
      { code: 'NL-DR', n: 14, visited: 1 },
      { code: 'NL-ZE', n: 0, visited: 0 },
      { code: 'NL-UT', n: 20, visited: 0 },
      { code: null, n: 3, visited: 2 },
    ],
  },
  all_time: 44,
  years: [
    { year: 2025, museums: 30 },
    { year: 2026, museums: 12 },
  ],
  ...over,
});

const html = (node: React.ReactNode, locale: Locale) => {
  setLocale(locale, { reload: false });
  const out = renderToStaticMarkup(<RouterProvider initialPath="/paspoort">{node}</RouterProvider>);
  expect(out).not.toContain('style=');
  return out;
};

describe('ProgressSummary', () => {
  it('names the list date beside the count and gives the bar an accessible name', () => {
    const out = html(<ProgressSummary progress={progress()} locale="nl" />, 'nl');
    expect(out).toContain('>37<');
    expect(out).toContain('van 512 musea met Museumkaart');
    expect(out).toContain('Lijst van november 2026');
    expect(out).toContain('aria-label="37 van 512 musea met Museumkaart, lijst van november 2026"');
    expect(out).toContain('max="512"');
    expect(out).toContain('progress-figures');
  });

  it('shows the three figures, "in {year}" from the newest year, in English too', () => {
    const out = html(<ProgressSummary progress={progress()} locale="en" />, 'en');
    expect(out).toContain('<dt>in 2026</dt><dd>12</dd>');
    expect(out).not.toContain('in 2025');
    expect(out).toContain('<dd>44</dd>');
    expect(out).toContain('of 12 provinces</dt><dd>2</dd>'); // the null row never counts
    expect(out).toContain('progress-card__big');
  });

  it('leaves the bar out at n = 0 and the list parts out without a list', () => {
    const empty = progress({ list: { published_on: '2026-11-05', n: 0, visited: 0, provinces: [] } });
    expect(html(<ProgressSummary progress={empty} locale="nl" />, 'nl')).not.toContain('<progress');
    const none = html(<ProgressSummary progress={progress({ list: null, years: [] })} locale="nl" />, 'nl');
    expect(none).toContain('>44<');
    expect(none).toContain('musea bezocht');
    expect(none).not.toContain('<progress');
    expect(none).not.toContain('Lijst van');
    expect(none).not.toContain('provincies');
    expect(none).not.toContain('>in 20');
  });
});

describe('ProvinceGrid', () => {
  const list = progress().list as NonNullable<Progress['list']>;

  it('lists the provinces with a bar each, skips the unknown row and names the date', () => {
    const out = html(<ProvinceGrid list={list} locale="nl" />, 'nl');
    expect(out).toContain('<h2 id="progress-provinces">Per provincie</h2>');
    expect(out).toContain('Lijst van november 2026');
    expect(out).toContain('Drenthe');
    expect(out).toContain('Noord-Holland');
    expect(out).not.toContain('onbekend');
    expect(out.match(/<li /g)).toHaveLength(4);
    expect(out.match(/<progress/g)).toHaveLength(3); // Zeeland has n = 0
    expect(out).toContain('aria-label="Noord-Holland: 9 van 80"');
    expect(out).toMatch(/1 \/ 14/);
  });

  it('works in English', () => {
    expect(html(<ProvinceGrid list={list} locale="en" />, 'en')).toContain('aria-label="North Holland: 9 of 80"');
  });
});

describe('signedMoney', () => {
  it('writes U+2212 for a negative amount and never passes a sign to Intl', () => {
    expect(nbsp(signedMoney(-7500, 'nl'))).toBe('− € 75,00');
    expect(signedMoney(-7500, 'en')).toBe('− €75.00');
    expect(nbsp(signedMoney(11150, 'nl'))).toBe('€ 111,50');
  });
});

describe('Savings', () => {
  const year = (over: Partial<SavingsYear> = {}): SavingsYear => ({
    year: 2026,
    card_type: 'adult',
    saved_cents: 18650,
    counted: 12,
    card_price_cents: 7500,
    net_cents: 11150,
    reason: null,
    unpriced: [],
    ...over,
  });
  const render = (savings: SavingsYear[], locale: Locale, shared = false) =>
    html(<Savings savings={savings} locale={locale} shared={shared} shareHref="/account#account-passport" />, locale);

  it('shows a positive year: figure, breakdown, no to-go line', () => {
    const out = nbsp(render([year()], 'nl'));
    expect(out).toContain('2026 · Bespaard met de kaart');
    expect(out).toContain('savings-card__figure">€ 111,50<');
    expect(out).toContain('netto');
    expect(out).toContain('Entree bij 12 musea');
    expect(out).toContain('€ 186,50');
    expect(out).toContain('− € 75,00');
    expect(out).toContain('Netto bespaard');
    expect(out).not.toContain('terugverdiend');
  });

  it('shows a negative year with the to-go line and no hyphen-minus before an amount', () => {
    const out = nbsp(render([year({ saved_cents: 5500, net_cents: -2000 })], 'nl'));
    expect(out).toContain('− € 20,00');
    expect(out).toContain('Nog € 20,00 en de kaart heeft zichzelf terugverdiend.');
    expect(out).not.toMatch(/-\s?€/);
    expect(render([year({ saved_cents: 5500, net_cents: -2000 })], 'en')).not.toMatch(/-\s?€/);
  });

  it('says there is no card price instead of a net figure', () => {
    const out = render([year({ card_price_cents: null, net_cents: null, reason: 'no_card_price' })], 'nl');
    expect(out).toContain('Geen kaartprijs bekend');
    expect(out).toContain('Entree bij 12 musea');
    expect(out).not.toContain('savings-card__figure');
    expect(out).not.toContain('Netto bespaard');
  });

  it('names unpriced museums quietly, marks stale ones, links only public ones', () => {
    const museum = (n: number, over: Record<string, unknown> = {}) => ({
      id: ID(n),
      slug: `museum-${n}`,
      name: `Museum ${n}`,
      name_en: null,
      place: 'Haarlem',
      ...over,
    });
    const out = render(
      [
        year({
          unpriced: [
            { museum: museum(1), stale: true },
            { museum: museum(2, { slug: null, name: 'Verborgen' }), stale: false },
          ],
        }),
      ],
      'nl',
    );
    expect(out).toContain('<a href="/musea/museum-1">Museum 1</a>');
    expect(out).toContain('(prijs verouderd)');
    expect(out).toContain('<span>Verborgen</span>');
  });

  it('puts the newest year first and has an empty state', () => {
    const out = render([year({ year: 2025 }), year({ year: 2026 })], 'en');
    expect(out.indexOf('2026 · ')).toBeLessThan(out.indexOf('2025 · '));
    expect(render([], 'nl')).toContain('Nog niets te berekenen');
  });

  it('links to the share setting only while not shared', () => {
    const open = render([year()], 'nl');
    expect(open).toContain('Alleen jij ziet dit');
    expect(open).toContain('<a href="/account#account-passport">Delen op je profiel</a>');
    const shared = render([year()], 'nl', true);
    expect(shared).toContain('Je deelt het netto bedrag');
    expect(shared).not.toContain('Delen op je profiel');
  });
});

describe('PublicSavings', () => {
  const render = (savings: readonly PublicSavingsYear[] | undefined, locale: Locale) =>
    html(<PublicSavings savings={savings} locale={locale} />, locale);

  it('renders nothing without years', () => {
    expect(render(undefined, 'nl')).toBe('');
    expect(render([], 'nl')).toBe('');
  });

  it('lists the net per year, newest first, and never a card price', () => {
    const out = nbsp(
      render(
        [
          { year: 2025, net_cents: 4000 },
          { year: 2026, net_cents: 11150 },
        ],
        'nl',
      ),
    );
    expect(out).toContain('Bespaard met de kaart');
    expect(out.indexOf('2026: € 111,50 netto')).toBeGreaterThan(-1);
    expect(out.indexOf('2026:')).toBeLessThan(out.indexOf('2025:'));
    expect(out).toContain('Een schatting');
    expect(out).not.toContain('Prijs van de');
    expect(render([{ year: 2026, net_cents: 500 }], 'en')).toContain('€5.00');
  });
});

describe('tabular-nums (criterion 5)', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  /** The selectors of every rule that sets tabular figures. */
  const tabular = [...css.matchAll(/([^{}]+)\{[^}]*font-variant-numeric:\s*tabular-nums/g)].flatMap((r) =>
    (r[1] ?? '').split(',').map((s) => s.replace(/\/\*[\s\S]*?\*\//g, '').trim()),
  );

  it('sets the figures of the saving, the public saving and the progress in tabular figures', () => {
    for (const cls of [
      'savings-card',
      'public-savings',
      'progress-card__big',
      'progress-figures',
      'province-grid__count',
    ])
      expect(tabular).toContain(`.${cls}`);
    setLocale('nl', { reload: false });
    const markup = renderToStaticMarkup(
      <RouterProvider initialPath="/paspoort">
        <Savings
          savings={[
            {
              year: 2026,
              card_type: 'adult',
              saved_cents: 8000,
              counted: 1,
              card_price_cents: 7500,
              net_cents: 500,
              reason: null,
              unpriced: [],
            },
          ]}
          locale="nl"
          shared
          shareHref="/account"
        />
        <PublicSavings savings={[{ year: 2026, net_cents: 500 }]} locale="nl" />
      </RouterProvider>,
    );
    expect(markup).toContain('savings-card');
    expect(markup).toContain('public-savings');
  });
});
