// The mail texts (A§9, ADR-0012, ADR-0013): fixed text in NL and EN, plain text. A code mail holds the
// code and fixed text only: the data has no field for a handle, a display name or any other submitted
// text, so none can reach a mail. The brand and the domain come from the configuration, never from here.
// P3c's moderation mails are the one place that quotes text a person wrote: the moderator's facts of a
// statement of reasons (plain text, validated below). A notice's explanation and the notifier's name never come in.

import { GROUNDS, type Statement } from '@mjk/contracts';

export type Locale = 'nl' | 'en';
export type MailKind =
  | 'code_signin'
  | 'code_signup'
  | 'code_email_change'
  | 'code_delete'
  | 'invite'
  | 'email_changed'
  | 'passkey_added'
  | 'account_deleted'
  | 'deletion_owner'
  | 'export_ready'
  | 'terms_changed'
  | 'notice_receipt'
  | 'notice_decision'
  | 'statement_of_reasons'
  | 'appeal_decision'
  | 'urgent_alert';

export type TemplateData = {
  brand: string;
  domain: string;
  /** The 6-digit code, or the invite code. */
  code?: string;
  /** The invite's last day, an ISO date. */
  validUntil?: string;
  /** The contact address of `email_changed` and `passkey_added`. */
  contact?: string;
  /** A notice's id (receipt, decision, appeal decision): the reference the notifier or member can quote. */
  reference?: string;
  /** The reported page as a path without the language prefix (`/reviews/<id>`, `/u/<handle>`); none when it is gone. */
  path?: string;
  /** `action_taken` or `no_action` (decision); `appeal_granted` or `appeal_denied` (appeal decision). */
  outcome?: string;
  /** The appeal link's signed reference and the instant the window closes; null or absent once it cannot be used. */
  appeal?: { reference: string; until: string } | null;
  /** The statement of reasons of a moderation action (`statementOf`). */
  statement?: Statement;
  /** The owner's deletion line (P3d): the deleted account's id, the deletion's instant and the member's choice. */
  deletion?: { accountId: string; at: string; choice: 'all' | 'keep' };
};

export type Rendered = { subject: string; text: string };

const SIX = /^\d{6}$/;
const INVITE = /^[0-9A-Z]{16}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HOST = /^[a-z0-9.-]{1,253}$/;
const WORD = /^[^\p{Cc}]{1,100}$/u;
const ADDRESS = /^[^\s@<>]{1,64}@[^\s@<>]{1,190}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REFERENCE = /^[A-Za-z0-9_-]{67}$/;
const PAGE = /^\/(?:reviews\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|u\/[a-z0-9_]{3,30})$/;
// Control characters (the newline is taken out first), the line and paragraph separators and the bidi controls.
const BAD_FACT_CHAR = /[\p{Cc}\u{2028}\u{2029}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u;

/** Thrown before any text is built; the message is fixed and quotes no value. */
function bad(): never {
  throw new Error('template: invalid data');
}

const CODE_TEXT = {
  code_signin: {
    nl: (b: string) => ({ subject: `Je inlogcode voor ${b}`, lead: `Je code om in te loggen bij ${b}:` }),
    en: (b: string) => ({ subject: `Your ${b} sign-in code`, lead: `Your code to sign in to ${b}:` }),
  },
  code_signup: {
    nl: (b: string) => ({
      subject: `Je code om een account bij ${b} te maken`,
      lead: `Je code om een account bij ${b} te maken:`,
    }),
    en: (b: string) => ({
      subject: `Your code to create a ${b} account`,
      lead: `Your code to create a ${b} account:`,
    }),
  },
  code_email_change: {
    nl: (b: string) => ({
      subject: `Je code om je e-mailadres bij ${b} te wijzigen`,
      lead: `Je code om je nieuwe e-mailadres bij ${b} te bevestigen:`,
    }),
    en: (b: string) => ({
      subject: `Your code to change your ${b} email address`,
      lead: `Your code to confirm your new ${b} email address:`,
    }),
  },
  code_delete: {
    nl: (b: string) => ({
      subject: `Je code om je account bij ${b} te verwijderen`,
      lead: `Je code om het verwijderen van je account bij ${b} te bevestigen:`,
    }),
    en: (b: string) => ({
      subject: `Your code to delete your ${b} account`,
      lead: `Your code to confirm the deletion of your ${b} account:`,
    }),
  },
} as const;

// A delete code is asked for from a signed-in session only (P3d): one the member did not ask for means someone
// else is signed in to their account, which the mail says instead of "ignore this email".
const DELETE_CODE_WARNING: Both = {
  nl: 'Heb je dit niet zelf aangevraagd? Dan is iemand anders ingelogd op je account. Log dan in, wijzig je wachtwoord als je er een hebt en log uit op alle apparaten via je accountpagina. Zonder deze code wordt er niets verwijderd.',
  en: 'Did you not ask for it? Then someone else is signed in to your account. Sign in, change your password if you have one and sign out everywhere on your account page. Without this code nothing is deleted.',
};

/** The moderator's text: 1 to 2,000 code points, newlines allowed, no other control character. */
function plainFacts(facts: string): string {
  if (facts.length === 0 || [...facts].length > 2000 || BAD_FACT_CHAR.test(facts.replaceAll('\n', ''))) bad();
  return facts;
}

type Both = { nl: string; en: string };
// Ground labels and actions are chosen by name, never by a computed message key.
const GROUND_LABEL: Record<string, Both> = {
  copyright: { nl: 'auteursrecht', en: 'copyright' },
  portrait_right: { nl: 'portretrecht', en: 'portrait rights' },
  privacy: { nl: 'privacy', en: 'privacy' },
  defamation: { nl: 'smaad of laster', en: 'defamation' },
  csam: { nl: 'seksueel misbruik van kinderen', en: 'child sexual abuse material' },
  threat: { nl: 'bedreiging', en: 'threats' },
  other_illegal: { nl: 'andere onwettige inhoud', en: 'other illegal content' },
  spam: { nl: 'spam of reclame', en: 'spam or advertising' },
  offensive: { nl: 'beledigende of kwetsende inhoud', en: 'offensive or hurtful content' },
  off_topic: { nl: 'niet over het museum', en: 'not about the museum' },
  not_own_work: { nl: 'niet je eigen werk', en: 'not your own work' },
  recognisable_people: { nl: 'herkenbare mensen op de foto', en: 'recognisable people in the photo' },
  artwork: {
    nl: 'foto van een kunstwerk dat niet getoond mag worden',
    en: 'photo of an artwork that may not be shown',
  },
  other_terms: { nl: 'een andere regel uit de voorwaarden', en: 'another rule in the terms' },
};
// The pairs the table allows (moderation_action_type_for_target); any other pair is refused here too.
const WHAT_DONE: Record<string, Both> = {
  'review/remove': { nl: 'Je review is verwijderd.', en: 'Your review was removed.' },
  'media/reject': {
    nl: 'Je foto is afgewezen en wordt niet getoond.',
    en: 'Your photo was rejected and is not shown.',
  },
  'media/remove': { nl: 'Je foto is verwijderd.', en: 'Your photo was removed.' },
  'profile/restrict': { nl: 'Je openbare profiel is verborgen.', en: 'Your public profile was hidden.' },
  'user/ban': { nl: 'Je account is geblokkeerd.', en: 'Your account was blocked.' },
};
const OUTCOME: Record<'notice_decision' | 'appeal_decision', Record<string, Both>> = {
  notice_decision: {
    action_taken: { nl: 'We hebben maatregelen genomen.', en: 'We have taken action.' },
    no_action: { nl: 'We hebben geen maatregel genomen.', en: 'We have not taken any action.' },
  },
  appeal_decision: {
    appeal_granted: {
      // A granted appeal changes nothing by itself (a restore or an unban follows), and a removed photo is gone.
      nl: 'Je bezwaar is toegewezen: we zijn het met je bezwaar eens en maken het besluit ongedaan waar dat mogelijk is. Een verwijderde foto kunnen we niet terugzetten. Je ziet het resultaat op de site.',
      en: 'Your appeal was granted: we agree with your objection and will undo the decision where that is possible. A removed photo cannot be brought back. You will see the result on the site.',
    },
    appeal_denied: {
      nl: 'Je bezwaar is afgewezen: het besluit blijft staan.',
      en: 'Your appeal was denied: the decision stands.',
    },
  },
};
const COURT: Both = {
  nl: 'Je kunt daarnaast altijd naar de rechter stappen.',
  en: 'You can also always take the matter to court.',
};
const WHEN = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', dateStyle: 'short', timeStyle: 'short' });

function when(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) bad();
  return WHEN.format(t);
}

/** The appeal paragraph, or '' when no appeal is open. The reference is the signed one, never an id. */
function appealPara(nl: boolean, domain: string, appeal: TemplateData['appeal']): string {
  if (appeal === undefined || appeal === null) return '';
  if (!REFERENCE.test(appeal.reference)) bad();
  const link = nl ? `https://${domain}/bezwaar#${appeal.reference}` : `https://${domain}/en/appeal#${appeal.reference}`;
  const until = when(appeal.until);
  return nl
    ? `Ben je het er niet mee eens? Je kunt tot ${until} bezwaar maken:\n${link}\n\n`
    : `Do you disagree? You can appeal until ${until}:\n${link}\n\n`;
}

/** The notice, statement, appeal and alert mails (P3c). Each one's data is validated before any text is built. */
function renderModeration(kind: MailKind, locale: Locale, data: TemplateData): Rendered {
  const { brand, domain } = data;
  const nl = locale === 'nl';
  const foot = `${brand} · ${domain}\n`;
  const court = `${COURT[locale]}\n\n`;

  // An alert with no notice content: no category, no target, no text.
  if (kind === 'urgent_alert') {
    return nl
      ? {
          subject: `Een melding bij ${brand} wacht op je`,
          text: `Er is een melding die nu je aandacht nodig heeft.\n\nhttps://admin.${domain}/\n\n${foot}`,
        }
      : {
          subject: `A notice at ${brand} needs you now`,
          text: `A notice needs your attention now.\n\nhttps://admin.${domain}/\n\n${foot}`,
        };
  }

  if (kind === 'statement_of_reasons') {
    const s = data.statement;
    if (s === undefined) bad();
    const done = WHAT_DONE[`${s.target_kind}/${s.type}`];
    const label = GROUND_LABEL[s.ground_ref];
    if (done === undefined || label === undefined) bad();
    if (!(GROUNDS[s.ground_kind] as readonly string[]).includes(s.ground_ref)) bad();
    const facts = s.facts === null ? '' : plainFacts(s.facts);
    const law = s.ground_kind === 'law';
    const head = nl
      ? `${done.nl}\n\nReden: ${law ? 'strijd met de wet' : 'strijd met onze voorwaarden'} (${label.nl}).\n`
      : `${done.en}\n\nReason: ${law ? 'conflict with the law' : 'conflict with our terms'} (${label.en}).\n`;
    const seen = facts === '' ? '' : nl ? `\nWat we hebben gezien:\n${facts}\n` : `\nWhat we found:\n${facts}\n`;
    const auto = nl
      ? `\nDit besluit is ${s.automated ? '' : 'niet '}automatisch genomen.\n`
      : `\nThis decision was ${s.automated ? '' : 'not '}made automatically.\n`;
    const until =
      s.until === null
        ? ''
        : nl
          ? `De blokkade duurt tot ${when(s.until)}.\n`
          : `The block lasts until ${when(s.until)}.\n`;
    const text = `${head}${seen}${auto}${until}\n${appealPara(nl, domain, s.appeal)}${court}${foot}`;
    return nl
      ? { subject: `Een besluit van ${brand} over jouw account of bijdrage`, text }
      : { subject: `A decision by ${brand} about your account or contribution`, text };
  }

  // The three notice mails name the notice by its id and nothing the notifier typed.
  if (data.reference === undefined || !UUID.test(data.reference)) bad();
  const ref = data.reference;

  if (kind === 'notice_receipt') {
    if (data.path !== undefined && !PAGE.test(data.path)) bad();
    const link = data.path === undefined ? '' : `https://${domain}${nl ? '' : '/en'}${data.path}`;
    const target = link === '' ? '' : `${nl ? 'Gemelde pagina' : 'Reported page'}:\n${link}\n\n`;
    return nl
      ? {
          subject: 'We hebben je melding ontvangen',
          text: `We hebben je melding bij ${brand} ontvangen en gaan hem beoordelen. Je hoort van ons wat we besluiten.\n\nReferentie: ${ref}\n\n${target}${foot}`,
        }
      : {
          subject: 'We have received your notice',
          text: `We have received your notice at ${brand} and will review it. We will let you know what we decide.\n\nReference: ${ref}\n\n${target}${foot}`,
        };
  }

  const outcome = data.outcome === undefined ? undefined : OUTCOME[kind as keyof typeof OUTCOME][data.outcome];
  if (outcome === undefined) bad();
  if (kind === 'appeal_decision') {
    return nl
      ? {
          subject: 'Ons besluit over je bezwaar',
          text: `We hebben je bezwaar (referentie ${ref}) beoordeeld.\n\n${outcome.nl}\n\n${court}${foot}`,
        }
      : {
          subject: 'Our decision on your appeal',
          text: `We have reviewed your appeal (reference ${ref}).\n\n${outcome.en}\n\n${court}${foot}`,
        };
  }
  const appeal = appealPara(nl, domain, data.appeal);
  return nl
    ? {
        subject: 'Ons besluit over je melding',
        text: `We hebben je melding (referentie ${ref}) beoordeeld.\n\n${outcome.nl}\n\n${appeal}${court}${foot}`,
      }
    : {
        subject: 'Our decision on your notice',
        text: `We have reviewed your notice (reference ${ref}).\n\n${outcome.en}\n\n${appeal}${court}${foot}`,
      };
}

export function render(kind: MailKind, locale: Locale, data: TemplateData): Rendered {
  const { brand, domain } = data;
  if (locale !== 'nl' && locale !== 'en') bad();
  if (!WORD.test(brand) || !HOST.test(domain)) bad();
  const nl = locale === 'nl';

  if (
    kind === 'notice_receipt' ||
    kind === 'notice_decision' ||
    kind === 'statement_of_reasons' ||
    kind === 'appeal_decision' ||
    kind === 'urgent_alert'
  )
    return renderModeration(kind, locale, data);

  if (kind === 'code_signin' || kind === 'code_signup' || kind === 'code_email_change' || kind === 'code_delete') {
    if (data.code === undefined || !SIX.test(data.code)) bad();
    const { subject, lead } = CODE_TEXT[kind][locale](brand);
    const ignore =
      kind === 'code_delete'
        ? DELETE_CODE_WARNING[locale]
        : nl
          ? 'Heb je dit niet aangevraagd? Dan kun je deze e-mail negeren.'
          : 'Did you not ask for it? Then you can ignore this email.';
    const valid = nl ? 'De code is 10 minuten geldig.' : 'The code is valid for 10 minutes.';
    return { subject, text: `${lead}\n\n${data.code}\n\n${valid} ${ignore}\n\n${brand} · ${domain}\n` };
  }

  // The owner's line for a restore's replay (P3d, owner Q4): the account's id, the instant and the choice. In
  // Dutch only (it goes to the owner's own contact address), and nothing that identifies the member but the id.
  if (kind === 'deletion_owner') {
    const del = data.deletion;
    if (del === undefined || !UUID.test(del.accountId) || (del.choice !== 'all' && del.choice !== 'keep')) bad();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(del.at)) bad();
    return {
      subject: `${brand}: account ${del.accountId} verwijderd`,
      text: `${del.accountId} deleted ${del.at} (${del.choice})\n\nBewaar dit bericht 35 dagen: na een restore uit een back-up van vóór dit moment moet deze verwijdering opnieuw worden uitgevoerd (docs/runbooks/restore-drill.md). Daarna mag het weg.\n\n${brand} · ${domain}\n`,
    };
  }

  // terms_changed (P3d, owner Q8): fixed text and the one link to the terms; no member data at all.
  if (kind === 'terms_changed') {
    const link = nl ? `https://${domain}/voorwaarden` : `https://${domain}/en/terms`;
    return nl
      ? {
          subject: `De voorwaarden van ${brand} zijn gewijzigd`,
          text: `De voorwaarden van ${brand} zijn gewijzigd. Lees ze hier:\n${link}\n\nJe accepteert de nieuwe versie voordat je weer iets plaatst.\n\n${brand} · ${domain}\n`,
        }
      : {
          subject: `The ${brand} terms have changed`,
          text: `The terms of ${brand} have changed. Read them here:\n${link}\n\nYou accept the new version before you post again.\n\n${brand} · ${domain}\n`,
        };
  }

  if (kind === 'invite') {
    if (data.code === undefined || !INVITE.test(data.code)) bad();
    if (data.validUntil === undefined || !DAY.test(data.validUntil)) bad();
    const link = nl
      ? `https://${domain}/inloggen#uitnodiging=${data.code}`
      : `https://${domain}/en/sign-in#invite=${data.code}`;
    return nl
      ? {
          subject: `Je uitnodiging voor ${brand}`,
          text: `Je bent uitgenodigd voor ${brand}.\n\nJe uitnodigingscode: ${data.code}\n\nOf open deze link om je aan te melden:\n${link}\n\nDe uitnodiging is geldig tot ${data.validUntil}.\n\n${brand} · ${domain}\n`,
        }
      : {
          subject: `Your invitation to ${brand}`,
          text: `You have been invited to ${brand}.\n\nYour invite code: ${data.code}\n\nOr open this link to sign up:\n${link}\n\nThe invitation is valid until ${data.validUntil}.\n\n${brand} · ${domain}\n`,
        };
  }

  // export_ready (P2c): the account page's plain link only, no export id, file name or data.
  if (kind === 'export_ready') {
    const link = nl ? `https://${domain}/account` : `https://${domain}/en/account`;
    return nl
      ? {
          subject: `Je gegevensexport van ${brand} staat klaar`,
          text: `Je gegevensexport van ${brand} staat klaar. Je kunt hem 24 uur lang downloaden op je accountpagina:\n${link}\n\n${brand} · ${domain}\n`,
        }
      : {
          subject: `Your ${brand} data export is ready`,
          text: `Your ${brand} data export is ready. You can download it from your account page for 24 hours:\n${link}\n\n${brand} · ${domain}\n`,
        };
  }

  const contact = data.contact;
  if (contact === undefined || !ADDRESS.test(contact)) bad();

  // account_deleted (P3d, A§13.5): the last mail, to the sealed address of an account that no longer exists. It
  // states what happened and what stays, and holds no link and nothing the member submitted.
  if (kind === 'account_deleted') {
    return nl
      ? {
          subject: `Je account bij ${brand} is verwijderd`,
          text: `Je account bij ${brand} is verwijderd, met je profiel, bezoeken, verlanglijst, foto's en de andere gegevens die erbij hoorden. Koos je ervoor je reviews te bewaren, dan staan die nu zonder foto's op de site als "voormalig lid". Kopieën in de back-ups verdwijnen binnen 35 dagen. Dit kan niet ongedaan worden gemaakt.\n\nVragen? Neem contact op via ${contact}.\n\n${brand} · ${domain}\n`,
        }
      : {
          subject: `Your ${brand} account was deleted`,
          text: `Your account at ${brand} was deleted, with your profile, visits, wishlist, photos and the other data that belonged to it. If you chose to keep your reviews, they now appear on the site without photos as "former member". Copies in the backups disappear within 35 days. This cannot be undone.\n\nQuestions? Contact ${contact}.\n\n${brand} · ${domain}\n`,
        };
  }

  // passkey_added (P2b, owner 2026-11-27): to the account's address, the member's alarm for a passkey
  // planted through a stolen session (A§16.2). It names no passkey, device or other submitted text, and
  // holds no link (a notice that teaches members to click mail links helps a phisher).
  if (kind === 'passkey_added') {
    return nl
      ? {
          subject: `Er is een passkey toegevoegd aan je ${brand}-account`,
          text: `Er is een passkey toegevoegd aan je account bij ${brand}. Daarmee kun je voortaan inloggen zonder code.\n\nWas jij dit niet? Log dan in, verwijder de passkey op je accountpagina (daarmee log je ook je andere sessies uit) en neem contact op via ${contact}.\n\n${brand} · ${domain}\n`,
        }
      : {
          subject: `A passkey was added to your ${brand} account`,
          text: `A passkey was added to your account at ${brand}. It can be used to sign in without a code.\n\nWas this not you? Sign in, remove the passkey on your account page (this also signs out your other sessions) and contact ${contact}.\n\n${brand} · ${domain}\n`,
        };
  }

  // email_changed: to the old address. It names neither the new address nor anything else submitted.
  return nl
    ? {
        subject: `Het e-mailadres van je ${brand}-account is gewijzigd`,
        text: `Het e-mailadres van je account bij ${brand} is gewijzigd. Vanaf nu gaan e-mails naar het nieuwe adres.\n\nWas jij dit niet? Neem dan contact op via ${contact}.\n\n${brand} · ${domain}\n`,
      }
    : {
        subject: `The email address of your ${brand} account was changed`,
        text: `The email address of your account at ${brand} was changed. From now on emails go to the new address.\n\nWas this not you? Contact ${contact}.\n\n${brand} · ${domain}\n`,
      };
}
