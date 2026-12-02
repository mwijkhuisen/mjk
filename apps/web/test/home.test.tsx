import { MkList, PROVINCE_CODES, Provinces, RecentReviews } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.tsx';
import { createQueryClient } from '../src/lib/api.ts';
import { apiPath } from '../src/lib/routes.ts';
import { setLocale } from '../src/paraglide/runtime.js';
import { review } from './review-fixture.ts';

const provinces = Provinces.parse({
  items: PROVINCE_CODES.map((code, i) => ({
    code,
    name_nl: `Provincie ${code}`,
    name_en: `Province ${code}`,
    museum_count: i + 1,
  })),
});
const withList = MkList.parse({ list: { published_on: '2026-11-05', n: 512 } });
const noList = MkList.parse({ list: null });

const museum = (n: number, slug: string, name: string) => ({
  id: `7b0d0c3e-5b2e-4f3a-8a53-0c2d5f9d1a1${n}`,
  slug,
  name,
  name_en: null,
});

function home(path: string, items: unknown[], mkList = withList): string {
  setLocale(path.startsWith('/en') ? 'en' : 'nl', { reload: false });
  const queryClient = createQueryClient();
  queryClient.setQueryData([apiPath.provinces], provinces);
  queryClient.setQueryData([apiPath.mkList], mkList);
  queryClient.setQueryData([apiPath.recentReviews], RecentReviews.parse({ items }));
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

const three = () => [
  review(),
  review({ id: '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5d', museum: museum(2, 'tweede', 'Tweedemuseum') }),
  review({ id: '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5e', museum: museum(3, 'derde', 'Derdemuseum') }),
];

afterEach(() => vi.unstubAllGlobals());

describe('the home page (server render: one document for everyone)', () => {
  it('renders the heading, search, pitch, three reviews and the provinces', () => {
    const html = home('/', three());
    expect(html).toContain('<h1>Alle musea van Nederland in één paspoort</h1>');
    expect(html).toContain('id="home-q"');
    expect(html).toContain('href="/kaart"');
    expect(html).toContain('href="/musea?mk=participating"');
    expect(html.match(/<article class="review-card/g)).toHaveLength(3);
    for (const slug of ['voorbeeld-museum', 'tweede', 'derde']) expect(html).toContain(`href="/musea/${slug}"`);
    expect(html).toContain('<p class="review-body" dir="auto">Mooie collectie.</p>');
    expect(html.match(/href="\/provincie\/[a-z-]+"/g)).toHaveLength(12);
    const pitch = html.slice(html.indexOf('class="home-pitch'));
    expect(pitch.slice(0, pitch.indexOf('</section>')).match(/class="visit-stamp /g)).toHaveLength(3);
    expect(html).toContain('Testmerk is in bèta');
    expect(html).toContain('href="/over#passport"');
    // The member's block mounts after hydration into an empty slot that every document has.
    expect(html).toContain('<div class="home-member-slot"></div>');
    expect(html).not.toContain('class="home-member ');
    expect(html).not.toContain('Hallo ');
    expect(html).not.toMatch(/style=/);
  });

  it('is the same document with and without the member hint', () => {
    const anonymous = home('/', three());
    vi.stubGlobal('localStorage', { getItem: () => '1', setItem: () => {}, removeItem: () => {} });
    expect(home('/', three())).toBe(anonymous);
  });

  it('has no recent-reviews section without reviews, and no Museumkaart link without a list', () => {
    const html = home('/en/', [], noList);
    expect(html).not.toContain('home-reviews');
    expect(html).not.toContain('Recent reviews');
    expect(html).not.toContain('mk=participating');
    expect(html).toContain('home-pitch');
  });
});
