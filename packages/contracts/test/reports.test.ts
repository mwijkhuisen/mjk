import { describe, expect, it } from 'vitest';
import { parseReportItem, REPORT_CATEGORIES, ReportAccepted, ReportRequest, reportItem } from '../src/index.ts';

const id = '0194f2c0-0000-7000-8000-000000000001';
const base = {
  target_kind: 'review',
  target_id: id,
  category: 'copyright',
  explanation: 'This is my photo.',
  name: 'A. Notifier',
  email: 'A@Example.NL',
  good_faith: true,
  altcha: 'abc',
  locale: 'nl',
};
const paths = (r: unknown) => {
  const p = ReportRequest.safeParse(r);
  return p.success ? null : p.error.issues.map((i) => i.path.join('.'));
};

describe('ReportRequest', () => {
  it('accepts a full notice and lower-cases the email', () => {
    const p = ReportRequest.parse(base);
    expect(p.email).toBe('a@example.nl');
  });

  it('accepts every category but appeal', () => {
    for (const category of REPORT_CATEGORIES) expect(paths({ ...base, category })).toBeNull();
    expect(paths({ ...base, category: 'appeal' })).toEqual(['category']);
  });

  it('accepts csam without a name and email, refuses other categories without them', () => {
    const { name: _n, email: _e, ...anon } = base;
    expect(paths({ ...anon, category: 'csam' })).toBeNull();
    expect(paths({ ...anon, category: 'privacy' })).toEqual(['name', 'email']);
    expect(paths({ ...anon, email: base.email })).toEqual(['name']);
    expect(paths({ ...anon, name: base.name })).toEqual(['email']);
  });

  it('takes a uuid for review and media and a handle for profile', () => {
    expect(paths({ ...base, target_kind: 'media' })).toBeNull();
    expect(paths({ ...base, target_id: 'nope' })).toEqual(['target_id']);
    expect(paths({ ...base, target_kind: 'profile', target_id: 'maria_1' })).toBeNull();
    expect(paths({ ...base, target_kind: 'profile', target_id: id })).toEqual(['target_id']);
    expect(paths({ ...base, target_kind: 'user' })).not.toBeNull();
  });

  it('checks good_faith, altcha, locale and unknown keys', () => {
    expect(paths({ ...base, good_faith: false })).toEqual(['good_faith']);
    expect(paths({ ...base, altcha: undefined })).toEqual(['altcha']);
    expect(paths({ ...base, locale: 'de' })).toEqual(['locale']);
    expect(paths({ ...base, extra: 1 })).not.toBeNull();
  });

  it('applies the review text rule to the explanation', () => {
    expect(ReportRequest.parse({ ...base, explanation: ' a\r\nb\t ' }).explanation).toBe('a\nb');
    expect(paths({ ...base, explanation: '   ' })).toEqual(['explanation']);
    expect(paths({ ...base, explanation: 'a\u0007b' })).toEqual(['explanation']);
    expect(paths({ ...base, explanation: 'a'.repeat(5001) })).toEqual(['explanation']);
    expect(paths({ ...base, explanation: 'a'.repeat(5000) })).toBeNull();
  });

  it('keeps the name to one line of 1 to 100 code points without bidi characters', () => {
    expect(paths({ ...base, name: 'a'.repeat(100) })).toBeNull();
    expect(paths({ ...base, name: 'a'.repeat(101) })).toEqual(['name']);
    expect(paths({ ...base, name: 'a\nb' })).toEqual(['name']);
    expect(paths({ ...base, name: 'a‮b' })).toEqual(['name']);
    expect(paths({ ...base, name: '  ' })).toEqual(['name']);
  });

  it('refuses a bad or long email', () => {
    expect(paths({ ...base, email: 'nope' })).toEqual(['email']);
    expect(paths({ ...base, email: `${'a'.repeat(250)}@x.nl` })).toEqual(['email']);
  });
});

it('ReportAccepted is strict', () => {
  expect(ReportAccepted.safeParse({ reference: id }).success).toBe(true);
  expect(ReportAccepted.safeParse({ reference: id, x: 1 }).success).toBe(false);
});

describe('parseReportItem', () => {
  it('reads the three shapes', () => {
    expect(parseReportItem(`review:${id}`)).toEqual({ target_kind: 'review', target_id: id });
    expect(parseReportItem(`media:${id}`)).toEqual({ target_kind: 'media', target_id: id });
    expect(parseReportItem('profile:maria_1')).toEqual({ target_kind: 'profile', target_id: 'maria_1' });
  });

  it('refuses everything else', () => {
    for (const s of [
      '',
      'review',
      'review:',
      'review:x',
      `profile:${id}`,
      'profile:Ab',
      `user:${id}`,
      `review:${id}:x`,
    ])
      expect(parseReportItem(s)).toBeNull();
  });

  it('round-trips through reportItem', () => {
    expect(parseReportItem(reportItem('media', id))).toEqual({ target_kind: 'media', target_id: id });
  });
});
