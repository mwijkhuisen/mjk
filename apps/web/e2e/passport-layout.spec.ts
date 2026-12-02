import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { expectFits, LAPTOP, openAccount, PHONE, signInWithCode, t } from './helpers.ts';

// P3h WP4: the passport, the wishlist, the public profile and the empty passport in the new design, at a phone's and a
// laptop's width in both engines: no sideways scroll, every tap target 44 px, the blocks in the board's order and the
// wide layout's two columns. Seeded members (seed-e2e.ts): `layout_<engine>` has three visits, three wishlist museums,
// a public log and wishlist and the public saving switched on; `layoutempty_<engine>` has nothing. The guard of
// fixtures.ts covers the CSP, the hosts, the console and hydration on every page.
// @passport-layout: its own pass in deploy/e2e/stack.sh, with the code buckets emptied first (two code sign-ins an
// engine took the main pass past code_prefix's 20 an hour from the one Playwright address).

/** Signs a seeded member in by a mailed code. */
async function signIn(page: Page, request: APIRequestContext, handle: string, name: string): Promise<void> {
  const email = `${handle.replace('_', '-')}@mjk.test`;
  const signedInAs = t('account_signed_in_as').replace('{name}', name).replace('{handle}', handle);
  await signInWithCode(page, request, email);
  await openAccount(page);
  await expect(page.getByText(signedInAs)).toBeVisible();
}

/** The tops of the elements, in document order, to check a page's order of blocks. */
const tops = (page: Page, selectors: string[]) =>
  Promise.all(
    selectors.map((s) =>
      page
        .locator(s)
        .first()
        .evaluate((el) => el.getBoundingClientRect().top + window.scrollY),
    ),
  );

test('@passport-layout the passport, the wishlist and the profile fit at 390 and 1280', async ({
  page,
  request,
  context,
  browserName,
}) => {
  test.slow(); // an ALTCHA solution, a mailed code and several page loads
  const handle = `layout_${browserName}`;
  await signIn(page, request, handle, `E2E Layout ${browserName}`);

  // The passport: in-page navigation (a full load would abort the account page's fetches, which WebKit logs).
  await page
    .getByRole('banner')
    .getByRole('link', { name: t('page_passport') })
    .click();
  await expect(page).toHaveURL(/\/paspoort$/);
  const visits = page.getByRole('region', { name: t('passport_h_visits') });
  await expect(visits.getByRole('listitem')).toHaveCount(3);
  await expect(page.locator('.last-stamps__item')).toHaveCount(3);

  await page.setViewportSize(PHONE);
  const blocks = [
    '.progress-card',
    '#progress-provinces',
    '#stamps-h',
    '#badges-h',
    '#passport-savings',
    '#passport-visits',
  ];
  const phone = await tops(page, blocks);
  expect(phone).toEqual([...phone].sort((a, b) => a - b));
  const stacked = await tops(page, ['.passport-page__progress', '.passport-page__savings']);
  expect(stacked[1], 'phone: the saving is below the progress').toBeGreaterThan(stacked[0] as number);

  await page.setViewportSize(LAPTOP);
  const progress = await page.locator('.passport-page__progress').boundingBox();
  const saving = await page.locator('.passport-page__savings').boundingBox();
  if (progress === null || saving === null) throw new Error('the passport blocks have no box');
  expect(Math.abs(progress.y - saving.y), 'laptop: the saving beside the progress, tops level').toBeLessThanOrEqual(2);
  expect(saving.x, 'laptop: the saving to the right').toBeGreaterThan(progress.x + 200);
  await expectFits(page, 'main', 'the passport');

  // The wishlist: three cards, each with its one-step visit.
  await page
    .getByRole('banner')
    .getByRole('link', { name: t('page_wishlist') })
    .click();
  await expect(page).toHaveURL(/\/verlanglijst$/);
  const cards = page.locator('.wishlist-item');
  await expect(cards).toHaveCount(3);
  await expect(page.getByText(t('wishlist_count').replace('{n}', '3'))).toBeVisible();
  await expect(page.getByRole('button', { name: t('marks_visit_one') })).toHaveCount(3);
  await expectFits(page, 'main', 'the wishlist');
  // The bookmark is the remove button, and pressed again it puts the museum back; the card stays in between.
  const bookmark = cards.first().locator('.marks-toggle');
  await expect(bookmark).toHaveAttribute('aria-pressed', 'true');
  await bookmark.click();
  await expect(bookmark).toHaveAttribute('aria-pressed', 'false');
  await bookmark.click();
  await expect(bookmark).toHaveAttribute('aria-pressed', 'true');
  await expect(cards).toHaveCount(3);
  // One tap logs a visit; the button goes, a status line with the way to a rating stays.
  await cards
    .first()
    .getByRole('button', { name: t('marks_visit_one') })
    .click();
  await expect(cards.first().getByText(t('marks_visit_saved'))).toBeVisible();
  await expect(cards.first().getByRole('link', { name: t('marks_visit_review') })).toBeVisible();
  await expect(page.getByRole('button', { name: t('marks_visit_one') })).toHaveCount(2);

  // P3j: the home page, in-page: the member's block after hydration (four visits now, three on the wishlist), the
  // visitor's passport preview hidden by html[data-member].
  await page.locator('.masthead__home').click();
  await expect(page).toHaveURL(/^https:\/\/mjk\.test\/$/);
  const member = page.locator('.home-member');
  await expect(
    member.getByRole('heading', { name: t('home_greeting').replace('{name}', `E2E Layout ${browserName}`) }),
  ).toBeVisible();
  await expect(member.locator('.progress-card')).toBeVisible();
  await expect(member.locator('.last-stamps__item')).toHaveCount(4);
  await expect(member.getByRole('link', { name: t('home_wishlist_all').replace('{n}', '3') })).toBeVisible();
  await expect(member.locator('.museum-card')).toHaveCount(1);
  await expect(page.locator('.home-pitch')).toBeHidden();
  await expectFits(page, 'main', 'the home page, signed in');
  // The empty slot keeps the room of a typical block until it mounts (A§15.1): never more than this block, which has
  // four stamps and a wishlist, so a member sees no gap; re-measure styles.css's min-height when this fails. Once the
  // block is in, the slot reserves nothing (:empty), so a shorter block leaves no hole. An empty probe slot reads the room.
  for (const size of [PHONE, LAPTOP]) {
    await page.setViewportSize(size);
    const room = await page.evaluate(() => {
      const slot = document.querySelector('.home-member-slot') as Element;
      const probe = document.createElement('div');
      probe.className = 'home-member-slot';
      slot.after(probe);
      const reserved = Number.parseFloat(getComputedStyle(probe).minHeight);
      probe.remove();
      return {
        block: document.querySelector('.home-member')?.getBoundingClientRect().height ?? 0,
        reserved,
        mounted: getComputedStyle(slot).minHeight,
      };
    });
    expect(room.reserved, `the reserved room at ${size.width}`).toBeGreaterThan(0);
    expect(room.reserved, `the reserved room at ${size.width}`).toBeLessThanOrEqual(room.block);
    expect(room.mounted, `the mounted slot at ${size.width}`).toBe('0px');
  }

  // The profile, signed out: the saving, the badges and the stamps after the progress; the log and the wishlist last.
  await context.clearCookies();
  await page.goto(`/u/${handle}`);
  await expect(page.getByRole('heading', { level: 1, name: `E2E Layout ${browserName}` })).toBeVisible();
  const order = await tops(page, [
    '#profile-progress',
    '#profile-savings',
    '#badges-h',
    '#stamps-h',
    '#profile-visits',
    '#profile-wishlist',
  ]);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  await expect(page.locator('#profile-savings + ul li')).toContainText(/2026: .+ netto/);
  await expect(page.locator('.last-stamps__item')).toHaveCount(3);
  await expectFits(page, 'main', 'the profile');
});

test('@passport-layout the empty passport shows the progress card and the way to the first stamp', async ({
  page,
  request,
  browserName,
}) => {
  test.slow();
  await signIn(page, request, `layoutempty_${browserName}`, `E2E Layout Empty ${browserName}`);
  await page
    .getByRole('banner')
    .getByRole('link', { name: t('page_passport') })
    .click();
  await expect(page).toHaveURL(/\/paspoort$/);
  await expect(page.getByRole('heading', { level: 2, name: t('passport_empty_h') })).toBeVisible();
  await expect(page.locator('.progress-card__big')).toHaveText('0');
  await expect(page.getByRole('link', { name: t('passport_empty_tick') })).toHaveAttribute('href', '/welkom');
  await expect(page.getByRole('link', { name: t('passport_empty_import') })).toHaveAttribute('href', '/welkom#import');
  for (const gone of ['#stamps-h', '#badges-h', '#passport-savings', '#passport-visits'])
    await expect(page.locator(gone)).toHaveCount(0);
  await expectFits(page, 'main', 'the empty passport');
});
