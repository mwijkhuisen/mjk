import { REPORT_FIELDS } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json' with { type: 'json' };
import nl from '../messages/nl.json' with { type: 'json' };
import { buildReport, errorText, ReportChange, ReportForm } from '../src/components/museum/ReportChange.tsx';
import { ApiError } from '../src/lib/api.ts';
import { setLocale } from '../src/paraglide/runtime.js';

// P3c WP 3.2: "Meld een wijziging" on the museum page. A member's slot (empty on the server), a select of the six
// fields with fixed labels, the right input per field, the request body, and the fixed error texts in NL and EN.

const html = (first?: (typeof REPORT_FIELDS)[number]) =>
  renderToStaticMarkup(<ReportForm slug="m" locale="nl" {...(first ? { first } : {})} />);

describe('the slot', () => {
  it('is empty on the server, whoever asks', () => {
    expect(renderToStaticMarkup(<ReportChange slug="m" locale="nl" />)).toBe('');
  });
});

describe('the form', () => {
  it('has a select of the six fields in the contract order, each with a fixed label', () => {
    setLocale('nl', { reload: false });
    const out = html();
    const first = out.match(/<select id="[^"]*-field"[^>]*>(.*?)<\/select>/s)?.[1] ?? '';
    expect([...first.matchAll(/<option value="([a-z_]+)"[^>]*>([^<]*)</g)].map((x) => x[1])).toEqual([
      ...REPORT_FIELDS,
    ]);
    for (const label of [
      nl.report_change_field_museumkaart_status,
      nl.report_change_field_admission_adult_cents,
      nl.report_change_field_photo_policy,
      nl.report_change_field_website,
      nl.report_change_field_closed_on,
      nl.report_change_field_temp_closed,
    ]) {
      expect(first).toContain(label);
    }
    expect(out).toContain(nl.report_change_h);
    expect(out).toContain(`maxLength="500"`);
    expect(out).not.toMatch(/style=/);
    expect(out.match(/<label /g)).toHaveLength(3);
  });

  it.each([
    ['museumkaart_status', '<select id="', [nl.mk_participating, nl.mk_left]],
    [
      'photo_policy',
      '<select id="',
      [nl.report_change_photo_allowed, nl.report_change_photo_no_flash, nl.report_change_photo_forbidden],
    ],
    ['temp_closed', '<select id="', [nl.report_change_temp_yes, nl.report_change_temp_no]],
    ['admission_adult_cents', 'type="number"', [nl.report_change_price_hint]],
    ['website', 'type="url"', [nl.report_change_website_hint]],
    ['closed_on', 'type="date"', [nl.report_change_closed_on_hint]],
  ] as const)('%s gets its own input', (field, marker, texts) => {
    setLocale('nl', { reload: false });
    const out = html(field);
    expect(out).toContain(marker);
    for (const text of texts) expect(out).toContain(text.replace("'", '&#x27;'));
    // exactly one value input besides the field select and the note
    expect(out.match(/<select /g)?.length).toBe(marker === '<select id="' ? 2 : 1);
  });

  it('renders in English too', () => {
    setLocale('en', { reload: false });
    const out = html('website');
    expect(out).toContain(en.report_change_h);
    expect(out).toContain(en.report_change_submit);
    setLocale('nl', { reload: false });
  });
});

describe('the request body', () => {
  it('sends the price as whole cents from euros, with a dot or a comma', () => {
    expect(buildReport('admission_adult_cents', '17.5', '')).toEqual({ field: 'admission_adult_cents', value: 1750 });
    expect(buildReport('admission_adult_cents', '17,10', '')).toEqual({ field: 'admission_adult_cents', value: 1710 });
    expect(buildReport('admission_adult_cents', '0', '')).toEqual({ field: 'admission_adult_cents', value: 0 });
    expect(buildReport('admission_adult_cents', '200', '')).toEqual({ field: 'admission_adult_cents', value: 20000 });
  });

  it('refuses what the contract refuses, before any request', () => {
    expect(buildReport('admission_adult_cents', '', '')).toBeUndefined();
    expect(buildReport('admission_adult_cents', 'abc', '')).toBeUndefined();
    expect(buildReport('admission_adult_cents', '200.01', '')).toBeUndefined();
    expect(buildReport('admission_adult_cents', '-1', '')).toBeUndefined();
    expect(buildReport('website', 'http://example.org', '')).toBeUndefined();
    expect(buildReport('website', 'https://exa mple.org', '')).toBeUndefined();
    expect(buildReport('website', '', '')).toBeUndefined();
    expect(buildReport('closed_on', '', '')).toBeUndefined();
    expect(buildReport('closed_on', '2020-13-01', '')).toBeUndefined();
    expect(buildReport('photo_policy', 'sometimes', '')).toBeUndefined();
    expect(buildReport('museumkaart_status', 'unknown', '')).toBeUndefined();
    expect(buildReport('temp_closed', 'yes', 'x'.repeat(501))).toBeUndefined();
  });

  it('sends the other values and a trimmed note, and no note key when it is blank', () => {
    expect(buildReport('website', ' https://example.org/a ', '  Staat op de site.  ')).toEqual({
      field: 'website',
      value: 'https://example.org/a',
      note: 'Staat op de site.',
    });
    expect(buildReport('temp_closed', 'yes', ' ')).toEqual({ field: 'temp_closed', value: true });
    expect(buildReport('temp_closed', 'no', '')).toEqual({ field: 'temp_closed', value: false });
    expect(buildReport('closed_on', '2024-05-01', '')).toEqual({ field: 'closed_on', value: '2024-05-01' });
    expect(buildReport('museumkaart_status', 'left', '')).toEqual({ field: 'museumkaart_status', value: 'left' });
  });
});

describe.each([
  ['nl', nl],
  ['en', en],
] as const)('the error texts in %s', (locale, messages) => {
  const err = (status: number, code: string) => new ApiError(status, code, [], null);
  it('has a fixed text for 409, 429, 503, 422 and 404', () => {
    setLocale(locale, { reload: false });
    expect(errorText(err(409, 'conflict'))).toBe(messages.report_change_err_conflict);
    expect(errorText(err(429, 'rate_limited'))).toBe(messages.report_change_err_rate_limited);
    expect(errorText(err(503, 'unavailable'))).toBe(messages.report_change_err_paused);
    expect(errorText(err(422, 'invalid'))).toBe(messages.report_change_err_invalid);
    expect(errorText(err(404, 'not_found'))).toBe(messages.report_change_err_gone);
  });
  it('falls back to the generic texts for anything else', () => {
    setLocale(locale, { reload: false });
    expect(errorText(err(500, 'internal'))).toBe(messages.auth_err_generic);
    expect(errorText(new TypeError('network'))).toBe(messages.auth_err_network);
  });
});
