import { expect, test } from './fixtures.ts';
import { mailbox, t } from './helpers.ts';

// P3d WP3 (criterion 3): the member deletes the account on the account page: the choice "keep" with its warning, a
// fresh code from the mail sink, the confirmation, the final message, and the session is gone. Each engine has its
// own seeded member (seed-e2e.ts: `delete_<engine>`), and one mailbox object reads the sign-in code and then the
// deletion code.

// @deletion: its own pass in deploy/e2e/stack.sh, with the code buckets emptied first. It asks for two codes an engine
// (the sign-in and the deletion), which the main pass's sign-ins leave no room for under code_prefix's 20 an hour
// from the one Playwright address.
test('@deletion delete the account with a fresh code and the "keep" choice', async ({ page, request, browserName }) => {
  test.slow(); // an ALTCHA solution and two mailed codes
  const email = `delete-${browserName}@mjk.test`;
  const name = `E2E Delete ${browserName}`;
  const handle = `delete_${browserName}`;
  const mail = mailbox(request, email);

  // 1. Sign in by code.
  await page.goto('/inloggen');
  const byCode = page.getByRole('region', { name: t('auth_code_heading') });
  await byCode.getByLabel(t('field_email')).fill(email);
  const send = byCode.getByRole('button', { name: t('action_send_code') });
  await expect(send).toBeEnabled({ timeout: 30_000 }); // the ALTCHA proof of work has solved
  await send.click();
  await page.getByLabel(t('field_code')).fill(await mail.code());
  await page.getByRole('button', { name: t('action_verify'), exact: true }).click();
  await expect(
    page.getByText(t('account_signed_in_as').replace('{name}', name).replace('{handle}', handle)),
  ).toBeVisible();

  // 2. The deletion section: "everything" by default and no warning; "keep" shows the warning.
  const section = page.getByRole('region', { name: t('delete_h') });
  await expect(section.getByLabel(t('delete_choice_all'))).toBeChecked();
  await expect(section.getByText(t('delete_keep_warning'))).toHaveCount(0);
  await section.getByLabel(t('delete_choice_keep')).check();
  await expect(section.getByText(t('delete_keep_warning'))).toBeVisible();

  // 3. A fresh code, then the confirmation: the final message, with a link home.
  await section.getByRole('button', { name: t('action_send_code') }).click();
  await expect(section.getByText(t('delete_code_sent').replace('{email}', email))).toBeVisible();
  await section.getByLabel(t('field_code')).fill(await mail.code());
  await section.getByRole('button', { name: t('delete_confirm') }).click();
  await expect(page.getByRole('heading', { level: 1, name: t('delete_done_h') })).toBeVisible();
  await expect(page.getByText(t('delete_done'))).toBeVisible();
  await expect(page.getByRole('link', { name: t('back_home') })).toBeVisible();

  // 4. Signed out at once: the account page sends the visitor to the sign-in page.
  // (No click on the home link first: a full load would abort the home page's fetch, which WebKit logs.)
  await page.goto('/account');
  await expect(page).toHaveURL(/\/inloggen$/);
});
