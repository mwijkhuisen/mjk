import { PublicPhoto, UserProfile } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.tsx';
import { ReportLink } from '../src/components/moderation/ReportLink.tsx';
import { PhotoGrid } from '../src/components/photos/Picture.tsx';
import { ReviewCard } from '../src/components/reviews/ReviewCard.tsx';
import { createQueryClient } from '../src/lib/api.ts';
import { ConfigContext } from '../src/lib/config.ts';
import { RouterProvider } from '../src/lib/router.tsx';
import { apiPath } from '../src/lib/routes.ts';
import { setLocale } from '../src/paraglide/runtime.js';
import { REVIEW_ID, review, reviewList } from './review-fixture.ts';

// P3c WP1.8: the report link sits beside every public item: a review card (outside the rating fold, so it shows
// while ratings are folded), each photo and the profile header. A plain link, `nofollow`, the item encoded.

const config = { brand: 'T', controller: 'T', contactEmail: 'a@b.nl', media: 'https://media.mjk.test' };
const PHOTO_ID = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5c';

const html = (node: React.ReactNode, locale: 'nl' | 'en' = 'nl') => {
  setLocale(locale, { reload: false });
  return renderToStaticMarkup(
    <ConfigContext value={config}>
      <RouterProvider initialPath="/">{node}</RouterProvider>
    </ConfigContext>,
  );
};

const photo = PublicPhoto.parse({
  id: PHOTO_ID,
  width: 1200,
  height: 800,
  alt_text: null,
  public_key: 'ab'.repeat(16),
  widths: [1200, 400],
});

describe('ReportLink', () => {
  it.each([
    ['review', REVIEW_ID, 'nl', `/melden?item=review%3A${REVIEW_ID}`, 'Meld deze review', '>Meld</a>'],
    ['media', PHOTO_ID, 'en', `/en/report?item=media%3A${PHOTO_ID}`, 'Report this photo', '>Report</a>'],
    ['profile', 'anna_b', 'nl', '/melden?item=profile%3Aanna_b', 'Meld dit profiel', '>Meld</a>'],
  ] as const)(
    '%s: a nofollow link with the encoded item and a name that says what is reported',
    (kind, id, locale, href, name, text) => {
      const out = html(<ReportLink kind={kind} id={id} locale={locale} />, locale);
      expect(out).toContain(`href="${href}"`);
      expect(out).toContain('rel="nofollow"');
      expect(out).toContain(`aria-label="${name}"`);
      expect(out).toContain(text);
      expect(out).not.toContain('style=');
    },
  );
});

describe('where the link appears', () => {
  it('a review card has it outside the rating fold', () => {
    const out = html(<ReviewCard review={review()} locale="nl" />);
    const link = `href="/melden?item=review%3A${REVIEW_ID}"`;
    expect(out).toContain(link);
    // The fold's body closes before the link: `fold-show` (the button) is the last thing the fold renders.
    expect(out.indexOf(link)).toBeGreaterThan(out.indexOf('fold-show'));
    expect(out).not.toContain('style=');
  });

  it('each public photo has its own link, and the card shows both', () => {
    const second = PublicPhoto.parse({ ...photo, id: '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5d' });
    const out = html(<PhotoGrid photos={[photo, second]} museum="Museum" handle="anna_b" locale="nl" />);
    expect(out).toContain(`href="/melden?item=media%3A${PHOTO_ID}"`);
    expect(out).toContain('href="/melden?item=media%3A0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5d"');
    expect(out.match(/rel="nofollow"/g)).toHaveLength(2);
    const card = html(<ReviewCard review={review({ photos: [photo] })} locale="en" />, 'en');
    expect(card).toContain(`href="/en/report?item=media%3A${PHOTO_ID}"`);
    expect(card).toContain(`href="/en/report?item=review%3A${REVIEW_ID}"`);
  });

  it('the profile header has it', () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(
      [apiPath.user('anna_b')],
      UserProfile.parse({
        handle: 'anna_b',
        display_name: 'Anna de Vries',
        member_since: '2026-03',
        indexable: false,
        progress: null,
        visits: null,
        wishlist: null,
      }),
    );
    queryClient.setQueryData([apiPath.userReviews('anna_b')], reviewList([]));
    setLocale('nl', { reload: false });
    const out = renderToStaticMarkup(<App path="/u/anna_b" queryClient={queryClient} config={config} />);
    expect(out).toContain('href="/melden?item=profile%3Aanna_b"');
    expect(out).toContain('rel="nofollow"');
    expect(out).not.toContain('style=');
  });
});
