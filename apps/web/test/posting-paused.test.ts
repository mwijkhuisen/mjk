import { describe, expect, it } from 'vitest';
import en from '../messages/en.json' with { type: 'json' };
import nl from '../messages/nl.json' with { type: 'json' };
import { describeError } from '../src/components/auth/errors.ts';
import { describeReviewError } from '../src/components/reviews/errors.ts';
import { ApiError } from '../src/lib/api.ts';
import { setLocale } from '../src/paraglide/runtime.js';

// P3c WP2.4 (owner Q11): the api answers 503 `unavailable` to sign-up and to creating or editing a review while
// posting is paused. The sign-up form and the review form show the fixed "posting is paused" text for it (their
// error texts are what both forms render); a delete and every other call keep their own texts.

const paused = new ApiError(503, 'unavailable', [], null);

describe.each([
  ['nl', nl],
  ['en', en],
] as const)('the paused message in %s', (locale, messages) => {
  it('is what the sign-up form shows for a 503 unavailable', () => {
    setLocale(locale, { reload: false });
    expect(describeError(paused, 'signup')).toEqual({ text: messages.posting_paused, fields: {} });
  });

  it('is what the review form shows for a 503 unavailable on create and on edit, not on delete', () => {
    setLocale(locale, { reload: false });
    expect(describeReviewError(paused, 'create').text).toBe(messages.posting_paused);
    expect(describeReviewError(paused, 'edit').text).toBe(messages.posting_paused);
    expect(describeReviewError(paused, 'delete').text).toBe(messages.auth_err_generic);
  });

  it('is not shown for another 503 of the auth forms', () => {
    setLocale(locale, { reload: false });
    expect(describeError(paused, 'verify').text).toBe(messages.auth_err_generic);
  });
});
