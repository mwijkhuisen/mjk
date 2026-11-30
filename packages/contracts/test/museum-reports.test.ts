import { describe, expect, it } from 'vitest';
import { MuseumReport, REPORT_FIELDS } from '../src/index.ts';

const paths = (v: unknown) => {
  const r = MuseumReport.safeParse(v);
  return r.success ? null : r.error.issues.map((i) => i.path.join('.'));
};

describe('MuseumReport', () => {
  it('accepts one value per field', () => {
    for (const r of [
      { field: 'museumkaart_status', value: 'left' },
      { field: 'museumkaart_status', value: 'participating' },
      { field: 'admission_adult_cents', value: 0 },
      { field: 'admission_adult_cents', value: 20000 },
      { field: 'photo_policy', value: 'no_flash' },
      { field: 'website', value: 'https://example.nl/a?b=c' },
      { field: 'closed_on', value: '2026-11-01' },
      { field: 'temp_closed', value: true },
    ]) {
      expect(paths(r)).toBeNull();
    }
    expect(REPORT_FIELDS).toHaveLength(6);
  });
  it('refuses a value of the wrong kind or range', () => {
    expect(paths({ field: 'museumkaart_status', value: 'unknown' })).toEqual(['value']);
    expect(paths({ field: 'admission_adult_cents', value: 20001 })).toEqual(['value']);
    expect(paths({ field: 'admission_adult_cents', value: -1 })).toEqual(['value']);
    expect(paths({ field: 'admission_adult_cents', value: 12.5 })).toEqual(['value']);
    expect(paths({ field: 'photo_policy', value: 'sometimes' })).toEqual(['value']);
    expect(paths({ field: 'website', value: 'http://example.nl' })).toEqual(['value']);
    expect(paths({ field: 'website', value: 'https://exa mple.nl' })).toEqual(['value']);
    expect(paths({ field: 'website', value: `https://e.nl/${'a'.repeat(2048)}` })).toEqual(['value']);
    expect(paths({ field: 'closed_on', value: '2026-13-01' })).toEqual(['value']);
    expect(paths({ field: 'temp_closed', value: 'true' })).toEqual(['value']);
  });
  it('takes a website by one parsed rule: https, a host, no user, no hostile character; stored as its href', () => {
    for (const value of [
      'https://a@evil.example/',
      'https://a:b@evil.example/',
      'https://',
      'https:',
      'https://\u0007e.nl/',
      'https://e.nl/\u0000',
      'https://e.nl/\u{202E}lmth',
      'https://e.nl/\u{2066}x',
      'https://e.nl/\u{2028}',
      'https://e.nl/\u{A0}',
      'https://e.nl/\uD800',
      'ftp://e.nl/',
      'javascript:alert(1)',
      `https://e.nl/${'é'.repeat(400)}`, // fits as text, but its href (percent-encoded) passes 2048
    ]) {
      expect(paths({ field: 'website', value }), JSON.stringify(value)).toEqual(['value']);
    }
    const value = (v: string) => (MuseumReport.parse({ field: 'website', value: v }) as { value: string }).value;
    expect(value('HTTPS://Example.NL')).toBe('https://example.nl/');
    expect(value('https://example.nl/a%20b')).toBe('https://example.nl/a%20b');
    expect(value('https://museum.example/é?x=1#y')).toBe('https://museum.example/%C3%A9?x=1#y');
  });
  it('refuses an unknown field, a missing value and other keys', () => {
    expect(paths({ field: 'name', value: 'x' })).toEqual(['field']);
    expect(paths({ field: 'temp_closed' })).toEqual(['value']);
    expect(paths({ field: 'temp_closed', value: true, extra: 1 })).toEqual(['']);
    expect(paths({ field: 'temp_closed', value: true, museum: 'x' })).toEqual(['']);
  });
  it('takes a note of 1 to 500 code points, with line breaks, normalised', () => {
    const r = MuseumReport.parse({ field: 'temp_closed', value: true, note: '  een\r\ntwee ' });
    expect(r.note).toBe('een\ntwee');
    expect(paths({ field: 'temp_closed', value: true, note: 'x'.repeat(500) })).toBeNull();
    expect(paths({ field: 'temp_closed', value: true, note: 'x'.repeat(501) })).toEqual(['note']);
    expect(paths({ field: 'temp_closed', value: true, note: '  ' })).toEqual(['note']);
    expect(paths({ field: 'temp_closed', value: true, note: 'a\u0000b' })).toEqual(['note']);
    expect(paths({ field: 'temp_closed', value: true, note: 'a‮b' })).toEqual(['note']);
    expect(paths({ field: 'temp_closed', value: true, note: 7 })).toEqual(['note']);
  });
});
