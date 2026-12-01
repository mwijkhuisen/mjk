import { expect, test } from './fixtures.ts';
import {
  ADMIN_URL,
  adminSignedIn,
  museumPath,
  publicContext,
  publicDetail,
  signUpMember,
  spareMuseums,
  t,
  watchPublic,
} from './helpers.ts';

// P3c WP3.6 (K4, K6): "Meld een wijziging" end to end, in each engine (Chromium's moderation is the admin's, WebKit's the
// moderator's: both are staff, so both may apply a report). A new member (the invite) reports a new adult price with a
// note on a museum of its own (helpers.ts `spareMuseums`: index 0 for Chromium, 1 for WebKit, so the engines never
// touch the same row); the form confirms, a second report of the same field is refused as already waiting. On the
// admin host the change queue lists the report with the reporter's handle and the note (as text), the report is
// applied, and a fresh load of the public museum page carries the new price.
// The museum page prints no price, so "shows the new price" is the museum answer in the fresh page's `mjk-state`
// block (and the same public API answer), not a text of the page.
// @photos: this spec runs in the pass with the admin sign-in budget (stack.sh), sharing adminSignedIn's session file with
// admin-flows.spec.ts; never @posting. It spends one invite use per engine.

// The signed-out SPA's 401 while adminSignedIn signs in itself (the browser logs it as a failed resource).
test.use({ baseURL: ADMIN_URL, allowedConsole: [/status of 401\b/] });

test('@photos a member reports a new price, a second report waits, a moderator applies it and the museum shows it', async ({
  page,
  request,
  browser,
  browserName,
}) => {
  test.setTimeout(240_000); // a sign-up, the admin sign-in and one apply
  const stamp = Date.now().toString(36);
  const handle = `rep_${browserName}_${stamp}`;
  const museum = (await spareMuseums(request))[browserName === 'chromium' ? 0 : 1];
  if (museum === undefined) throw new Error('no spare museum');
  // Never a seeded price (500 + 50 k cents), so the apply is seen to change it.
  const price =
    browserName === 'chromium'
      ? { typed: '17.35', cents: 1735, shown: '€ 17,35' }
      : { typed: '18.45', cents: 1845, shown: '€ 18,45' };
  const note = `E2E prijs ${browserName} ${stamp}`;

  const memberContext = await publicContext(browser);
  try {
    // 1. The member reports a price; the same field again is "already waiting" (a 409 the browser logs as a resource error).
    const member = await memberContext.newPage();
    const memberWatch = await watchPublic(member, browserName, [/status of 409\b/]);
    await signUpMember(member, request, handle);
    await member.goto(museumPath('nl', museum.slug));
    const slot = member.locator('section.report-change');
    await slot.locator('summary').click(); // the slot is the member's, so it shows once the marks have loaded
    const field = slot.getByLabel(t('report_change_field'), { exact: true });
    await field.selectOption('admission_adult_cents');
    const value = slot.getByLabel(t('report_change_value'), { exact: true });
    await value.fill(price.typed);
    await slot.getByLabel(t('report_change_note'), { exact: true }).fill(note);
    const submit = slot.getByRole('button', { name: t('report_change_submit'), exact: true });
    await submit.click();
    await expect(slot.getByRole('status')).toHaveText(t('report_change_sent'));

    await value.fill('19.00');
    await submit.click();
    await expect(slot.getByRole('alert')).toHaveText(t('report_change_err_conflict'));

    // 2. The admin host: the queue of members' reports lists it with the reporter's handle and the note.
    await adminSignedIn(page, request, browserName);
    await page.goto('/wijzigingen');
    await page.getByLabel(t('admin_cur_origin'), { exact: true }).selectOption('report');
    const card = page.locator('main article').filter({ hasText: note });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText(museum.name);
    await expect(card).toContainText(t('admin_cur_f_admission_adult_cents'));
    await expect(card).toContainText(price.shown);
    await expect(card).toContainText(`${t('admin_cur_reporter')}: ${handle}`);
    await expect(card).toContainText(`${t('admin_cur_note')}: ${note}`);
    await expect(card).toContainText(t('admin_cur_origin_report'));

    // 3. Applied, and a fresh load of the museum page reads the new price (its own museum fetch).
    await card.getByRole('button', { name: t('admin_approve'), exact: true }).click();
    await expect(card.getByRole('status')).toHaveText(t('admin_cur_applied'));
    await member.goto(museumPath('nl', museum.slug));
    const state = JSON.parse((await member.locator('#mjk-state').textContent()) ?? '{}') as Record<
      string,
      { admission_adult_cents?: number | null }
    >;
    expect(state[`/api/v1/museums/${museum.slug}`]?.admission_adult_cents).toBe(price.cents);
    expect((await publicDetail(request, museum.slug)).admission_adult_cents).toBe(price.cents);
    memberWatch.check();
  } finally {
    await memberContext.close();
  }
});
