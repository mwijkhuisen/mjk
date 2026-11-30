import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import {
  ADMIN_URL,
  adminSignedIn,
  museumPath,
  PUBLIC_URL,
  publicContext,
  publicDetail,
  spareMuseums,
  t,
  watchPublic,
} from './helpers.ts';

// P3c WP3.6 (K3, K5, K6): the curation screens and the status panel end to end. Chromium is the admin (owner_chromium:
// the museum, list and sync screens are admin-only), WebKit the moderator (owner_webkit):
//   - Chromium: a museum found on /musea gets another photo policy, the form says it is saved and the public museum
//     answer (the fresh page's `mjk-state`, and the API) carries it; the lists screen shows the current N;
//   - both: the status panel renders its sections (the mail count against the cap, the disk, the backup and the
//     drill as unknown: nothing writes `guard/backup` or `guard/drill` in the stack, the queues, jobs and sync runs);
//   - WebKit: the moderator gets the not-found screen on /musea, no link to it, and can open /status.
// The museum page prints no photo policy (only the review form's warning does), so "on the public page" is the museum
// answer the page carries. Every test is @photos: the pass with the admin sign-in budget, sharing adminSignedIn's
// session file with admin-flows.spec.ts. The guard of fixtures.ts covers every admin page.

// The signed-out SPA's 401 while adminSignedIn signs in itself (the browser logs it as a failed resource).
test.use({ baseURL: ADMIN_URL, allowedConsole: [/status of 401\b/] });

const nav = (page: Page) => page.getByRole('navigation', { name: t('admin_nav_label') });

test('@photos the admin changes a museum`s photo policy: saved, and the public museum carries it', async ({
  page,
  request,
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'the museum screens are the admin`s (Chromium)');
  test.setTimeout(180_000);
  const museum = (await spareMuseums(request))[2];
  if (museum === undefined) throw new Error('no spare museum');
  const was = (await publicDetail(request, museum.slug)).photo_policy;
  const target = was === 'forbidden' ? 'allowed' : 'forbidden';

  await adminSignedIn(page, request, browserName);
  await page.goto('/musea');
  await expect(nav(page).getByRole('link', { name: t('admin_cur_nav_museums'), exact: true })).toBeVisible();
  await page.getByLabel(t('admin_cur_search'), { exact: true }).fill(museum.name);
  await page.getByRole('button', { name: t('admin_cur_search_do'), exact: true }).click();
  await page.getByRole('main').getByRole('link', { name: museum.name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: t('admin_cur_h_museum'), exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: museum.name, exact: true })).toBeVisible();

  const policy = page.getByLabel(t('admin_cur_f_photo_policy'), { exact: true });
  await expect(policy).toHaveValue(was); // the form holds what the public museum answers
  await policy.selectOption(target);
  await page.getByRole('button', { name: t('admin_cur_save'), exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: t('admin_cur_saved') })).toBeVisible();

  // Public: the museum API, and a fresh page load's own state block.
  await expect.poll(async () => (await publicDetail(request, museum.slug)).photo_policy).toBe(target);
  const context = await publicContext(browser);
  try {
    const reader = await context.newPage();
    const watch = await watchPublic(reader, browserName);
    await reader.goto(museumPath('nl', museum.slug));
    const state = JSON.parse((await reader.locator('#mjk-state').textContent()) ?? '{}') as Record<
      string,
      { photo_policy?: string }
    >;
    expect(state[`/api/v1/museums/${museum.slug}`]?.photo_policy).toBe(target);
    watch.check();
  } finally {
    await context.close();
  }
});

test('@photos the lists screen shows the current N of the Museumkaart list', async ({ page, request, browserName }) => {
  test.skip(browserName !== 'chromium', 'the list screen is the admin`s (Chromium)');
  test.setTimeout(120_000);
  const { list } = (await (await request.get(`${PUBLIC_URL}/api/v1/mk-list`)).json()) as {
    list: { n: number } | null;
  };
  await adminSignedIn(page, request, browserName);
  await page.goto('/lijsten');
  await expect(page.getByRole('heading', { level: 1, name: t('admin_cur_nav_lists'), exact: true })).toBeVisible();
  if (list === null) await expect(page.getByText(t('admin_cur_lists_empty'))).toBeVisible();
  else
    await expect(page.getByRole('main').locator('ul li').first()).toContainText(
      t('admin_cur_list_n').replace('{n}', String(list.n)),
    );
});

test('@photos the status panel renders its sections for the admin and the moderator', async ({
  page,
  request,
  browserName,
}) => {
  test.setTimeout(120_000);
  await adminSignedIn(page, request, browserName);
  await page.goto('/status');
  await expect(page.getByRole('heading', { level: 1, name: t('admin_status_nav'), exact: true })).toBeVisible();
  const row = (label: string) => page.getByRole('main').locator('ul li').filter({ hasText: label }).first();
  // Nothing writes a backup or a drill mark in the stack: both are unknown, and an unknown one asks for attention.
  for (const label of [t('admin_status_backup'), t('admin_status_drill')]) {
    await expect(row(label)).toContainText(t('admin_status_unknown'), { timeout: 30_000 });
    await expect(row(label)).toContainText(t('admin_status_attention'));
  }
  // The mails of the month against the cap the stack's api and worker read (MJK_MAIL_CAP, deploy/e2e/compose.yaml).
  await expect(row(t('admin_status_mail'))).toContainText(
    new RegExp(t('admin_status_mail_of').replace('{count}', '\\d+').replace('{cap}', '300')),
  );
  // stack.sh writes a fresh guard/disk before each pass: a known share, or unknown when that file is not read.
  await expect(row(t('admin_status_disk'))).toContainText(
    new RegExp(`${t('admin_status_free').replace('{pct}', '\\d+')}|${t('admin_status_unknown')}`),
  );
  await expect(row(t('admin_status_failed'))).toBeVisible();
  await expect(row(t('admin_status_sync'))).toBeVisible();
  for (const heading of [t('admin_status_queues'), t('admin_status_jobs'), t('admin_cur_nav_syncs')])
    await expect(page.getByRole('heading', { level: 2, name: heading, exact: true })).toBeVisible();
});

test('@photos the moderator gets the not-found screen on /musea and can open /status', async ({
  page,
  request,
  browserName,
}) => {
  test.skip(browserName !== 'webkit', 'the moderator is WebKit`s owner');
  test.setTimeout(120_000);
  await adminSignedIn(page, request, browserName);
  await page.goto('/musea');
  await expect(page.getByRole('heading', { level: 1, name: t('admin_not_found_title'), exact: true })).toBeVisible();
  await expect(page.getByText(t('admin_not_found_text'))).toBeVisible();
  // The navigation offers no admin-only link, and the status panel is there.
  for (const name of [t('admin_cur_nav_museums'), t('admin_cur_nav_lists'), t('admin_cur_nav_matches')])
    await expect(nav(page).getByRole('link', { name, exact: true })).toHaveCount(0);
  await nav(page)
    .getByRole('link', { name: t('admin_status_nav'), exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: t('admin_status_nav'), exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: t('admin_status_jobs'), exact: true })).toBeVisible();
});
