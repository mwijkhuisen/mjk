import {
  EXPLANATION_MAX,
  REPORT_CATEGORIES,
  ReportAccepted,
  type ReportCategory,
  ReportRequest,
  type ReportTargetKind,
} from '@mjk/contracts';
import { type FormEvent, useState } from 'react';
import type { z } from 'zod';
import { ApiError, sendJson } from '../../lib/api.ts';
import type { Locale } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { Altcha } from '../auth/Altcha.tsx';
import { describeError, type Failure, fieldText, useAction } from '../auth/errors.ts';
import { CheckField, Field, FormError } from '../auth/fields.tsx';
import { Mail } from './Mail.tsx';

// The report form (P3c, DSA art. 16): the category, the explanation, who reports (not for a csam notice), the
// good-faith statement and ALTCHA. The server answers 202 with the reference, which is the only receipt of a
// notice without an email address.

const CATEGORY_LABEL: Record<ReportCategory, () => string> = {
  copyright: m.report_cat_copyright,
  portrait: m.report_cat_portrait,
  privacy: m.report_cat_privacy,
  defamation: m.report_cat_defamation,
  csam: m.report_cat_csam,
  threat: m.report_cat_threat,
  other_illegal: m.report_cat_other_illegal,
  terms: m.report_cat_terms,
};

/** The text of a field this form owns; the other fields (altcha, email) use the shared texts. */
function reportFieldText(name: string): string {
  switch (name) {
    case 'category':
      return m.report_err_category();
    case 'explanation':
      return m.report_err_explanation();
    case 'name':
      return m.report_err_name();
    case 'good_faith':
      return m.report_err_good_faith();
    default:
      return fieldText(name);
  }
}

const fieldsOfIssues = (error: z.ZodError): Record<string, string> =>
  Object.fromEntries(
    error.issues.flatMap((issue) =>
      typeof issue.path[0] === 'string' ? [[issue.path[0], reportFieldText(issue.path[0])]] : [],
    ),
  );

/** 404: the item left the public pages; 429: the day's limit; the rest as everywhere, with this form's field texts. */
function failureOf(error: unknown): Failure {
  if (error instanceof ApiError && error.status === 404) return { text: m.report_err_gone(), fields: {} };
  if (error instanceof ApiError && error.status === 429) return { text: m.report_err_limit(), fields: {} };
  const failure = describeError(error, 'plain');
  return {
    text: failure.text,
    fields: Object.fromEntries(Object.keys(failure.fields).map((n) => [n, reportFieldText(n)])),
  };
}

export function ReportForm({
  locale,
  target,
}: {
  locale: Locale;
  target: { target_kind: ReportTargetKind; target_id: string };
}) {
  const [category, setCategory] = useState('');
  const [explanation, setExplanation] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [goodFaith, setGoodFaith] = useState(false);
  const [payload, setPayload] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [sent, setSent] = useState<{ reference: string; mailed: boolean } | null>(null);
  const { busy, failure, setFailure, run } = useAction('plain');

  if (sent !== null) {
    return (
      <section className="stack" aria-labelledby="report-sent">
        <h2 id="report-sent">{m.report_sent_h()}</h2>
        <p role="status">
          {m.report_sent_reference()} <code>{sent.reference}</code>
        </p>
        <p>{m.report_sent_keep()}</p>
        {sent.mailed ? <p>{m.report_sent_mail()}</p> : null}
      </section>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = ReportRequest.safeParse({
      ...target,
      category,
      explanation,
      ...(name.trim() === '' ? {} : { name }),
      ...(email.trim() === '' ? {} : { email }),
      good_faith: goodFaith,
      altcha: payload ?? '',
      locale,
    });
    if (!parsed.success) {
      setFailure({ text: m.auth_err_bad_request(), fields: fieldsOfIssues(parsed.error) });
      return;
    }
    void run(async () => {
      // Single use: the next try solves a new challenge, whatever this one's answer.
      setPayload(null);
      setRound((n) => n + 1);
      try {
        const done = await sendJson('POST', '/api/v1/reports', parsed.data, ReportAccepted);
        setSent({ reference: done.reference, mailed: parsed.data.email !== undefined });
      } catch (error) {
        setFailure(failureOf(error));
      }
    });
  };

  const fieldError = (n: string) => failure?.fields[n];
  const categoryError = fieldError('category');
  const explanationError = fieldError('explanation');
  return (
    <form method="post" className="stack" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor="report-category">{m.report_category()}</label>
        <select
          id="report-category"
          name="category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          aria-invalid={categoryError === undefined ? undefined : true}
          aria-describedby={categoryError === undefined ? undefined : 'report-category-error'}
        >
          <option value="">{m.report_category_choose()}</option>
          {REPORT_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABEL[c]()}
            </option>
          ))}
        </select>
        {categoryError === undefined ? null : (
          <p id="report-category-error" className="field__error">
            {categoryError}
          </p>
        )}
      </div>
      <div className="field">
        <label htmlFor="report-explanation">{m.report_explanation()}</label>
        <p id="report-explanation-hint" className="field__hint">
          {m.report_hint_explanation()}
        </p>
        <textarea
          id="report-explanation"
          name="explanation"
          rows={6}
          maxLength={EXPLANATION_MAX}
          value={explanation}
          onChange={(e) => setExplanation(e.target.value)}
          aria-invalid={explanationError === undefined ? undefined : true}
          aria-describedby={
            explanationError === undefined
              ? 'report-explanation-hint'
              : 'report-explanation-hint report-explanation-error'
          }
        />
        {explanationError === undefined ? null : (
          <p id="report-explanation-error" className="field__error">
            {explanationError}
          </p>
        )}
      </div>
      <Field
        label={m.report_name()}
        hint={m.report_hint_contact()}
        error={fieldError('name')}
        name="name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        autoComplete="name"
        maxLength={100}
      />
      <Field
        label={m.report_email()}
        hint={m.report_hint_contact()}
        error={fieldError('email')}
        name="email"
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        autoComplete="email"
        autoCapitalize="none"
        spellCheck={false}
      />
      <CheckField
        label={m.report_good_faith()}
        error={fieldError('good_faith')}
        name="good_faith"
        checked={goodFaith}
        onChange={(e) => setGoodFaith(e.target.checked)}
      />
      <Altcha key={round} locale={locale} onPayload={setPayload} />
      {fieldError('altcha') === undefined ? null : <p className="field__error">{fieldError('altcha')}</p>}
      <noscript>
        <p>
          {m.report_no_js()} <Mail />
        </p>
      </noscript>
      <FormError failure={failure} />
      <button type="submit" className="button" disabled={busy || payload === null}>
        {m.report_submit()}
      </button>
    </form>
  );
}
