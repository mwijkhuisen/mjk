import { MuseumReport, MuseumReportAccepted, REPORT_FIELDS, REPORT_NOTE_MAX, type ReportField } from '@mjk/contracts';
import { type FormEvent, useId, useState } from 'react';
import { ApiError, sendJson } from '../../lib/api.ts';
import { useMarks } from '../../lib/member.ts';
import type { Locale } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { TermsAccept } from '../account/TermsAccept.tsx';
import { describeError } from '../auth/errors.ts';

// "Meld een wijziging" (P3c K4, owner Q7): a member's structured report of one museum field, under the museum page.
// Labels are chosen by name, never by a
// computed key. The value is validated with the same MuseumReport contract the api uses; the note is plain text.

const FIELD_LABEL: Record<ReportField, () => string> = {
  museumkaart_status: () => m.report_change_field_museumkaart_status(),
  admission_adult_cents: () => m.report_change_field_admission_adult_cents(),
  photo_policy: () => m.report_change_field_photo_policy(),
  website: () => m.report_change_field_website(),
  closed_on: () => m.report_change_field_closed_on(),
  temp_closed: () => m.report_change_field_temp_closed(),
};

/** The value input's first state: the selects start on their first option, the others empty. */
const initial = (field: ReportField): string =>
  field === 'museumkaart_status'
    ? 'participating'
    : field === 'photo_policy'
      ? 'allowed'
      : field === 'temp_closed'
        ? 'yes'
        : '';

/** The typed value of the input's text, or undefined when there is none (the contract then refuses it). */
function typedValue(field: ReportField, text: string): unknown {
  if (field === 'temp_closed') return text === 'yes';
  if (text.trim() === '') return undefined;
  // Euros to whole cents: round, so 17.1 * 100 = 1710.0000000000002 is 1710.
  if (field === 'admission_adult_cents') return Math.round(Number(text.replace(',', '.')) * 100);
  return text.trim();
}

/** The request body for what the member typed, or undefined when the contract refuses it. */
export function buildReport(field: ReportField, text: string, note: string): MuseumReport | undefined {
  const parsed = MuseumReport.safeParse({
    field,
    value: typedValue(field, text),
    ...(note.trim() === '' ? {} : { note: note.trim() }),
  });
  return parsed.success ? parsed.data : undefined;
}

export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'conflict':
        return m.report_change_err_conflict();
      case 'rate_limited':
        return m.report_change_err_rate_limited();
      case 'unavailable':
        return m.report_change_err_paused();
      case 'invalid':
        return m.report_change_err_invalid();
      case 'not_found':
        return m.report_change_err_gone();
    }
  }
  return describeError(error, 'plain').text;
}

/** A member's slot: empty for everyone else, on the server and in the first client render (A§15.1). */
export function ReportChange({ slug, locale }: { slug: string; locale: Locale }) {
  return useMarks() === undefined ? null : <ReportForm slug={slug} locale={locale} />;
}

export function ReportForm({
  slug,
  locale,
  first = 'museumkaart_status',
}: {
  slug: string;
  locale: Locale;
  first?: ReportField;
}) {
  const uid = useId();
  // P3d: a 403 `terms_required` shows the accept panel instead of the error; the member sends again afterwards.
  const [terms, setTerms] = useState(false);
  const [field, setField] = useState<ReportField>(first);
  const [text, setText] = useState(initial(first));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const report = buildReport(field, text, note);
    if (report === undefined) return setStatus({ ok: false, text: m.report_change_err_invalid() });
    setBusy(true);
    setStatus(null);
    try {
      await sendJson('POST', `/api/v1/museums/${slug}/changes`, report, MuseumReportAccepted);
      setText(initial(field));
      setNote('');
      setStatus({ ok: true, text: m.report_change_sent() });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'terms_required') setTerms(true);
      else setStatus({ ok: false, text: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  const id = (name: string) => `${uid}-${name}`;
  return (
    <section className="report-change" aria-label={m.report_change_h()}>
      <details>
        <summary>{m.report_change_h()}</summary>
        <form method="post" className="stack" onSubmit={(e) => void submit(e)} noValidate>
          <p>{m.report_change_intro()}</p>
          <div className="field">
            <label htmlFor={id('field')}>{m.report_change_field()}</label>
            <select
              id={id('field')}
              value={field}
              onChange={(e) => {
                const next = REPORT_FIELDS.find((f) => f === e.target.value);
                if (next === undefined) return;
                setField(next);
                setText(initial(next));
                setStatus(null);
              }}
            >
              {REPORT_FIELDS.map((f) => (
                <option key={f} value={f}>
                  {FIELD_LABEL[f]()}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={id('value')}>{m.report_change_value()}</label>
            {field === 'admission_adult_cents' ? (
              <>
                <p id={id('hint')} className="field__hint">
                  {m.report_change_price_hint()}
                </p>
                <input
                  id={id('value')}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  max="200"
                  step="0.01"
                  value={text}
                  aria-describedby={id('hint')}
                  onChange={(e) => setText(e.target.value)}
                />
              </>
            ) : field === 'website' ? (
              <>
                <p id={id('hint')} className="field__hint">
                  {m.report_change_website_hint()}
                </p>
                <input
                  id={id('value')}
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  maxLength={2048}
                  value={text}
                  aria-describedby={id('hint')}
                  onChange={(e) => setText(e.target.value)}
                />
              </>
            ) : field === 'closed_on' ? (
              <>
                <p id={id('hint')} className="field__hint">
                  {m.report_change_closed_on_hint()}
                </p>
                <input
                  id={id('value')}
                  type="date"
                  max={new Date().toLocaleDateString('sv')}
                  value={text}
                  aria-describedby={id('hint')}
                  onChange={(e) => setText(e.target.value)}
                />
              </>
            ) : (
              <select id={id('value')} value={text} onChange={(e) => setText(e.target.value)}>
                {field === 'museumkaart_status' ? (
                  <>
                    <option value="participating">{m.mk_participating()}</option>
                    <option value="left">{m.mk_left()}</option>
                  </>
                ) : field === 'photo_policy' ? (
                  <>
                    <option value="allowed">{m.report_change_photo_allowed()}</option>
                    <option value="no_flash">{m.report_change_photo_no_flash()}</option>
                    <option value="forbidden">{m.report_change_photo_forbidden()}</option>
                  </>
                ) : (
                  <>
                    <option value="yes">{m.report_change_temp_yes()}</option>
                    <option value="no">{m.report_change_temp_no()}</option>
                  </>
                )}
              </select>
            )}
          </div>
          <div className="field">
            <label htmlFor={id('note')}>{m.report_change_note()}</label>
            <p id={id('note-hint')} className="field__hint">
              {m.report_change_note_hint()}
            </p>
            <textarea
              id={id('note')}
              rows={3}
              maxLength={REPORT_NOTE_MAX}
              value={note}
              aria-describedby={id('note-hint')}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          {terms ? <TermsAccept locale={locale} onAccepted={() => setTerms(false)} /> : null}
          {status === null ? null : status.ok ? (
            <p role="status" className="notice">
              {status.text}
            </p>
          ) : (
            <p role="alert" className="form-error">
              {status.text}
            </p>
          )}
          <button type="submit" className="button" disabled={busy}>
            {m.report_change_submit()}
          </button>
        </form>
      </details>
    </section>
  );
}
