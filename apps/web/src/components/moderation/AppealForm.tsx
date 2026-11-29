import { AppealRequest, EXPLANATION_MAX, REFERENCE } from '@mjk/contracts';
import { type FormEvent, useEffect, useState } from 'react';
import { ApiError, sendJson } from '../../lib/api.ts';
import type { Locale } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { describeError, type Failure, useAction } from '../auth/errors.ts';
import { FormError } from '../auth/fields.tsx';
import { Loading } from '../layout/Layout.tsx';
import { Mail } from './Mail.tsx';

// The appeal form (P3c, DSA art. 20). The reference travels in the URL fragment of the link in the mail, which no
// server ever sees, so it is read after hydration only (the server render and the first client render are the same
// heading and "Loading") and then removed from the address bar. Nothing here is rendered from it.

/** undefined: not read yet; null: absent or malformed; else the reference. */
function useReference(): string | null | undefined {
  const [reference, setReference] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const hash = location.hash.slice(1);
    const parsed = REFERENCE.safeParse(hash);
    setReference(parsed.success ? parsed.data : null);
    if (hash !== '') history.replaceState(history.state, '', location.pathname + location.search);
  }, []);
  return reference;
}

/** 422 naming `reference`: a bad or expired link; 409: already appealed; the rest as everywhere. */
function failureOf(error: unknown): Failure {
  if (error instanceof ApiError) {
    if (error.status === 422 && error.fields.includes('reference')) return { text: m.appeal_err_invalid(), fields: {} };
    if (error.status === 409) return { text: m.appeal_err_done(), fields: {} };
    if (error.status === 422 && error.fields.includes('explanation'))
      return { text: m.auth_err_bad_request(), fields: { explanation: m.report_err_explanation() } };
  }
  return describeError(error, 'plain');
}

export function AppealForm({ locale }: { locale: Locale }) {
  const reference = useReference();
  const [explanation, setExplanation] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, failure, setFailure, run } = useAction('plain');

  if (reference === undefined) {
    return (
      <>
        <Loading />
        <noscript>
          <p>
            {m.appeal_no_js()} <Mail />
          </p>
        </noscript>
      </>
    );
  }
  if (reference === null) {
    return (
      <p>
        {m.appeal_no_reference()} <Mail />
      </p>
    );
  }
  if (sent) {
    return (
      <p role="status" className="notice">
        {m.appeal_sent()}
      </p>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = AppealRequest.safeParse({ reference, explanation, locale });
    if (!parsed.success) {
      setFailure({ text: m.auth_err_bad_request(), fields: { explanation: m.report_err_explanation() } });
      return;
    }
    void run(async () => {
      try {
        await sendJson('POST', '/api/v1/appeals', parsed.data);
        setSent(true);
      } catch (error) {
        setFailure(failureOf(error));
      }
    });
  };

  const explanationError = failure?.fields.explanation;
  return (
    <form method="post" className="stack" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor="appeal-explanation">{m.appeal_explanation()}</label>
        <p id="appeal-explanation-hint" className="field__hint">
          {m.appeal_hint_explanation()}
        </p>
        <textarea
          id="appeal-explanation"
          name="explanation"
          rows={6}
          maxLength={EXPLANATION_MAX}
          value={explanation}
          onChange={(e) => setExplanation(e.target.value)}
          aria-invalid={explanationError === undefined ? undefined : true}
          aria-describedby={
            explanationError === undefined
              ? 'appeal-explanation-hint'
              : 'appeal-explanation-hint appeal-explanation-error'
          }
        />
        {explanationError === undefined ? null : (
          <p id="appeal-explanation-error" className="field__error">
            {explanationError}
          </p>
        )}
      </div>
      <FormError failure={failure} />
      <button type="submit" className="button" disabled={busy}>
        {m.appeal_submit()}
      </button>
    </form>
  );
}
