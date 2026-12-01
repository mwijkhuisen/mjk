import { GROUNDS } from '@mjk/contracts';
import { describe, expect, it } from 'vitest';
import { type Locale, type MailKind, render, type TemplateData } from '../../src/mail/templates.ts';

// Fixed texts only (A§9): the brand, the domain and the code or invite link go in, nothing submitted does.

// Built at run time: the brand is configuration, never a literal under apps/.
const BRAND = ['Test', 'Brand'].join('');
const DOMAIN = 'example.test';
const CODE = '123456';
const INVITE = '0123456789ABCDEF';
const base = { brand: BRAND, domain: DOMAIN };

const cases: [MailKind, Partial<TemplateData>][] = [
  ['code_signin', { code: CODE }],
  ['code_signup', { code: CODE }],
  ['code_email_change', { code: CODE }],
  ['code_delete', { code: CODE }],
  ['invite', { code: INVITE, validUntil: '2026-12-31' }],
  ['email_changed', { contact: 'help@example.test' }],
  ['passkey_added', { contact: 'help@example.test' }],
  ['account_deleted', { contact: 'help@example.test' }],
  ['export_ready', {}],
  ['terms_changed', {}],
];

describe.each(['nl', 'en'] as const)('%s', (locale: Locale) => {
  it.each(cases)('%s holds the brand and its code or link', (kind, extra) => {
    const { subject, text } = render(kind, locale, { ...base, ...extra });
    expect(subject).toContain(BRAND);
    expect(text).toContain(BRAND);
    if (kind.startsWith('code_')) {
      expect(text).toContain(CODE);
      expect(text).toMatch(locale === 'nl' ? /10 minuten/ : /10 minutes/);
      expect(subject).not.toContain(CODE);
    }
    if (kind === 'invite') {
      expect(text).toContain(INVITE);
      expect(text).toContain(
        locale === 'nl'
          ? `https://${DOMAIN}/inloggen#uitnodiging=${INVITE}`
          : `https://${DOMAIN}/en/sign-in#invite=${INVITE}`,
      );
      expect(text).toContain('2026-12-31');
    }
    if (kind === 'email_changed' || kind === 'passkey_added') expect(text).toContain('help@example.test');
    if (kind === 'passkey_added') {
      expect(subject).toMatch(/passkey/);
      expect(text).toMatch(locale === 'nl' ? /verwijder de passkey/ : /remove the passkey/);
    }
    if (kind === 'export_ready') {
      // The account page's link and nothing else: no id, no file name.
      expect(text.match(/https:\/\/\S+/g)).toEqual([
        locale === 'nl' ? `https://${DOMAIN}/account` : `https://${DOMAIN}/en/account`,
      ]);
      expect(text).toMatch(locale === 'nl' ? /24 uur/ : /24 hours/);
    }
  });

  it.each(cases)('%s ignores submitted text it has no field for', (kind, extra) => {
    // A caller (or a bug) that passes a handle, a display name or markup along: none of it may appear.
    const hostile = { handle: '</script>', display_name: 'Eve <b>Evil</b>', newEmail: 'new@evil.test' };
    const clean = render(kind, locale, { ...base, ...extra });
    const dirty = render(kind, locale, { ...base, ...extra, ...hostile } as TemplateData);
    expect(dirty).toEqual(clean);
    const all = `${dirty.subject}\n${dirty.text}`;
    expect(all).not.toMatch(/script|Evil|evil\.test/);
    expect(all).not.toContain('<');
  });
});

it('refuses data that is not what the template takes, without quoting it', () => {
  for (const data of [
    { ...base, code: '12345' },
    { ...base, code: '1234567' },
    { ...base, code: '12345a' },
    { ...base },
    { ...base, brand: 'bad\nbrand', code: CODE },
    { ...base, domain: 'EXAMPLE.test/x', code: CODE },
  ]) {
    expect(() => render('code_signin', 'en', data)).toThrow('template: invalid data');
  }
  expect(() => render('invite', 'en', { ...base, code: 'short', validUntil: '2026-12-31' })).toThrow();
  expect(() => render('invite', 'en', { ...base, code: INVITE, validUntil: 'soon' })).toThrow();
  expect(() => render('email_changed', 'en', { ...base })).toThrow();
  expect(() => render('passkey_added', 'en', { ...base })).toThrow();
  expect(() => render('passkey_added', 'nl', { ...base, contact: 'not an address' })).toThrow();
  expect(() => render('code_signin', 'fr' as Locale, { ...base, code: CODE })).toThrow();
});

it('the email_changed notice holds no address but the contact', () => {
  const { text } = render('email_changed', 'en', { ...base, contact: 'help@example.test' });
  expect(text.match(/\S+@\S+/g)).toEqual(['help@example.test.']);
});

describe('the moderation mails (P3c)', () => {
  const ID = '0192f3a0-0000-7000-8000-000000000001';
  const REF = 'A'.repeat(67);
  const stmt = (over: Record<string, unknown> = {}) => ({
    id: ID,
    created_at: '2026-12-01T10:00:00.000Z',
    type: 'remove' as const,
    target_kind: 'review' as const,
    ground_kind: 'terms' as const,
    ground_ref: 'spam',
    facts: 'Twee regels.\nDe tweede.',
    automated: false,
    until: null,
    appeal: { reference: REF, until: '2027-06-02T10:00:00.000Z' },
    ...over,
  });

  it.each(['nl', 'en'] as const)('%s: every kind renders with the brand and a fixed subject', (locale) => {
    const mails: [MailKind, Partial<TemplateData>][] = [
      ['notice_receipt', { reference: ID, path: `/reviews/${ID}` }],
      [
        'notice_decision',
        { reference: ID, outcome: 'action_taken', appeal: { reference: REF, until: '2027-06-02T10:00:00Z' } },
      ],
      ['notice_decision', { reference: ID, outcome: 'no_action', appeal: null }],
      ['statement_of_reasons', { statement: stmt() }],
      ['appeal_decision', { reference: ID, outcome: 'appeal_denied' }],
      ['urgent_alert', {}],
    ];
    for (const [kind, extra] of mails) {
      const { subject, text } = render(kind, locale, { ...base, ...extra });
      expect(`${subject}${text}`).toContain(BRAND);
      expect(text).toContain(DOMAIN);
      expect(text).not.toContain('undefined');
    }
  });

  it('the receipt links the page, with /en first in English and none when it is gone', () => {
    expect(render('notice_receipt', 'nl', { ...base, reference: ID, path: '/u/alice_1' }).text).toContain(
      `\nhttps://${DOMAIN}/u/alice_1\n`,
    );
    expect(render('notice_receipt', 'en', { ...base, reference: ID, path: `/reviews/${ID}` }).text).toContain(
      `https://${DOMAIN}/en/reviews/${ID}`,
    );
    expect(render('notice_receipt', 'en', { ...base, reference: ID }).text).not.toMatch(/https?:/);
  });

  it('the decision names the outcome, the appeal link while open, and always the court', () => {
    const open = render('notice_decision', 'en', {
      ...base,
      reference: ID,
      outcome: 'no_action',
      appeal: { reference: REF, until: '2027-06-02T10:00:00Z' },
    }).text;
    expect(open).toContain(`https://${DOMAIN}/en/appeal#${REF}`);
    expect(open).toContain('court');
    const closed = render('notice_decision', 'nl', {
      ...base,
      reference: ID,
      outcome: 'action_taken',
      appeal: null,
    }).text;
    expect(closed).not.toContain('/bezwaar');
    expect(closed).toContain('rechter');
    expect(
      render('notice_decision', 'nl', {
        ...base,
        reference: ID,
        outcome: 'action_taken',
        appeal: { reference: REF, until: '2027-06-02T10:00:00Z' },
      }).text,
    ).toContain(`https://${DOMAIN}/bezwaar#${REF}`);
  });

  it('the statement holds the ground, the facts, "not automated", the ban end and the appeal link', () => {
    const text = render('statement_of_reasons', 'en', {
      ...base,
      statement: stmt({
        type: 'ban',
        target_kind: 'user',
        ground_kind: 'law',
        ground_ref: 'threat',
        until: '2027-01-31T09:00:00.000Z',
      }),
    }).text;
    expect(text).toContain('Your account was blocked.');
    expect(text).toContain('conflict with the law (threats)');
    expect(text).toContain('Twee regels.\nDe tweede.');
    expect(text).toContain('not made automatically');
    expect(text).toContain('until 2027-01-31 10:00');
    expect(text).toContain(`https://${DOMAIN}/en/appeal#${REF}`);
    expect(text).toContain('court');
    const done = render('statement_of_reasons', 'nl', {
      ...base,
      statement: stmt({ automated: true, facts: null, appeal: null }),
    }).text;
    expect(done).toContain('automatisch genomen');
    expect(done).not.toContain('niet automatisch');
    expect(done).not.toContain('/bezwaar');
  });

  it('has a label for every ground and refuses an unknown or mismatched one', () => {
    for (const ref of GROUNDS.law)
      render('statement_of_reasons', 'en', { ...base, statement: stmt({ ground_kind: 'law', ground_ref: ref }) });
    for (const ref of GROUNDS.terms)
      render('statement_of_reasons', 'nl', { ...base, statement: stmt({ ground_ref: ref }) });
    for (const over of [{ ground_ref: 'nope' }, { ground_kind: 'law', ground_ref: 'spam' }, { type: 'ban' }]) {
      expect(() => render('statement_of_reasons', 'en', { ...base, statement: stmt(over) })).toThrow(
        'template: invalid data',
      );
    }
  });

  it('refuses control characters in the facts but takes newlines, and bad references and outcomes', () => {
    for (const facts of ['a\u0000b', 'a\rb', 'a\u{202E}b', '', 'x'.repeat(2001)]) {
      expect(() => render('statement_of_reasons', 'en', { ...base, statement: stmt({ facts }) })).toThrow();
    }
    expect(() =>
      render('statement_of_reasons', 'en', {
        ...base,
        statement: stmt({ appeal: { reference: 'short', until: '2027-06-02T10:00:00Z' } }),
      }),
    ).toThrow();
    expect(() => render('notice_receipt', 'en', { ...base, reference: 'not-a-uuid' })).toThrow();
    expect(() => render('notice_receipt', 'en', { ...base, reference: ID, path: '/reviews/x' })).toThrow();
    expect(() => render('notice_decision', 'en', { ...base, reference: ID, outcome: 'appeal_granted' })).toThrow();
    expect(() => render('appeal_decision', 'en', { ...base, reference: ID, outcome: 'no_action' })).toThrow();
  });

  it('the appeal decision never says the decision was reversed, and keeps the court line', () => {
    for (const locale of ['nl', 'en'] as const) {
      const granted = render('appeal_decision', locale, { ...base, reference: ID, outcome: 'appeal_granted' }).text;
      const denied = render('appeal_decision', locale, { ...base, reference: ID, outcome: 'appeal_denied' }).text;
      for (const text of [granted, denied]) {
        expect(text).not.toMatch(/reversed|herzien|teruggedraaid|artikel|article/i);
        expect(text).toContain(locale === 'nl' ? 'rechter' : 'court');
      }
      expect(granted).toContain(locale === 'nl' ? 'waar dat mogelijk is' : 'where that is possible');
      expect(granted).toContain(
        locale === 'nl'
          ? 'Een verwijderde foto kunnen we niet terugzetten.'
          : 'A removed photo cannot be brought back.',
      );
      expect(granted).toContain(
        locale === 'nl' ? 'Je ziet het resultaat op de site.' : 'You will see the result on the site.',
      );
      expect(denied).toContain(locale === 'nl' ? 'het besluit blijft staan' : 'the decision stands');
    }
  });

  it('the alert holds the admin link and nothing about a notice', () => {
    for (const locale of ['nl', 'en'] as const) {
      const { subject, text } = render('urgent_alert', locale, { ...base, reference: ID, path: `/reviews/${ID}` });
      expect(text).toContain(`https://admin.${DOMAIN}/`);
      expect(`${subject}${text}`).not.toContain(ID);
      expect(text.match(/https?:\/\/\S+/g)).toEqual([`https://admin.${DOMAIN}/`]);
    }
  });
});

describe('the deletion mails (P3d)', () => {
  it('a delete code warns that someone else is signed in instead of "ignore this email"', () => {
    for (const locale of ['nl', 'en'] as const) {
      const { subject, text } = render('code_delete', locale, { ...base, code: CODE });
      expect(subject).toMatch(locale === 'nl' ? /verwijderen/ : /delete/);
      expect(text).toMatch(locale === 'nl' ? /iemand anders ingelogd/ : /someone else is signed in/);
      expect(text).not.toMatch(locale === 'nl' ? /kun je deze e-mail negeren/ : /ignore this email/);
    }
  });

  it('the confirmation holds no address but the contact, no link, and names the backups', () => {
    for (const locale of ['nl', 'en'] as const) {
      const { subject, text } = render('account_deleted', locale, { ...base, contact: 'help@example.test' });
      expect(text.match(/\S+@\S+/g)).toEqual(['help@example.test.']);
      expect(`${subject}\n${text}`).not.toMatch(/https?:\/\//);
      expect(text).toContain('35');
    }
    expect(() => render('account_deleted', 'en', { ...base })).toThrow();
  });

  it("the owner's line holds the id, the instant and the choice, and nothing else of the member", () => {
    const deletion = {
      accountId: '0190e5c4-1111-7222-8333-444455556666',
      at: '2026-12-01T12:00:00.000Z',
      choice: 'keep',
    } as const;
    const { subject, text } = render('deletion_owner', 'nl', { ...base, deletion });
    expect(subject).toContain(deletion.accountId);
    expect(text.split('\n')[0]).toBe(`${deletion.accountId} deleted ${deletion.at} (keep)`);
    expect(text).not.toMatch(/@/);
    for (const bad of [
      { ...deletion, accountId: 'alice@example.test' },
      { ...deletion, at: 'yesterday' },
      { ...deletion, choice: 'some' as 'all' },
    ])
      expect(() => render('deletion_owner', 'nl', { ...base, deletion: bad })).toThrow('template: invalid data');
    expect(() => render('deletion_owner', 'nl', { ...base })).toThrow();
  });
});

it('terms_changed links only to the terms and holds no address or member text', () => {
  const nl = render('terms_changed', 'nl', base);
  const en = render('terms_changed', 'en', base);
  expect(nl.text.match(/https?:\/\/\S+/g)).toEqual([`https://${DOMAIN}/voorwaarden`]);
  expect(en.text.match(/https?:\/\/\S+/g)).toEqual([`https://${DOMAIN}/en/terms`]);
  expect(`${nl.subject}${nl.text}${en.subject}${en.text}`).not.toMatch(/@/);
});

it('the passkey_added notice holds no address but the contact, and no link', () => {
  for (const locale of ['nl', 'en'] as const) {
    const { subject, text } = render('passkey_added', locale, { ...base, contact: 'help@example.test' });
    expect(text.match(/\S+@\S+/g)).toEqual(['help@example.test.']);
    expect(`${subject}\n${text}`).not.toMatch(/https?:\/\//);
  }
});
