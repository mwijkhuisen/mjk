import { type MuseumDetail, VISIT_NOTE_MAX, Visit, VisitCreate, VisitPatch } from '@mjk/contracts';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { ApiError, sendJson } from '../../lib/api.ts';
import { formatDate } from '../../lib/format.ts';
import { markVisited, setWishlisted, useMarks } from '../../lib/member.ts';
import { Link } from '../../lib/router.tsx';
import { type Locale, pathOf } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { describeError } from '../auth/errors.ts';
import { VisitStamp } from '../passport/VisitStamp.tsx';
import { dismissVisit, isClosed, offerReview, openReview, useReviewSignal, visitChanged } from '../reviews/signal.ts';
import { IconBookmark, IconStamp } from '../ui/icons.tsx';
import { PROVINCE_NAME, provinceSlugOf } from './provinces.ts';

// A member's own marks on the public pages (A§15.1). The markup of a visitor and of a member is the
// same until the browser has the marks: the slots are empty on the server and in the first client
// render, and a fixed minimum height keeps the card from shifting when it fills.

/** The wishlist call both toggles share: PUT or DELETE, a failure shown next to the button. */
function useWishlist(museumId: string) {
  const marks = useMarks();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const wanted = marks?.wishlist.has(museumId) === true;
  const toggle = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await setWishlisted(museumId, !wanted);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return { marks, wanted, busy, failed, toggle: () => void toggle() };
}

/** A list card's marks: the 44 px icon-only wishlist toggle, filled while pressed. */
export function MarkSlot({ museumId, name }: { museumId: string; name: string }) {
  const { marks, wanted, busy, failed, toggle } = useWishlist(museumId);
  return (
    <div className="marks-slot marks-slot--compact">
      {marks === undefined ? null : (
        <>
          {marks.visited.has(museumId) ? (
            <span className="badge badge--visited">
              <IconStamp /> {m.marks_visited()}
            </span>
          ) : null}
          <button
            type="button"
            className="marks-toggle"
            aria-pressed={wanted}
            aria-label={m.marks_wishlist_for({ name })}
            disabled={busy}
            onClick={toggle}
          >
            <IconBookmark />
          </button>
          {failed ? (
            <span role="alert" className="form-error">
              {m.marks_failed()}
            </span>
          ) : null}
        </>
      )}
    </div>
  );
}

const textOf = (error: unknown): string => {
  if (error instanceof ApiError && error.status === 409) return m.marks_visit_duplicate();
  if (error instanceof ApiError && error.status === 422) return m.marks_visit_future();
  return describeError(error, 'plain').text;
};

/** The date and the note of a visit: the panel's change (PATCH) and "Nog een bezoek" (POST) share it. */
function DateNoteForm({
  initialDate,
  initialNote,
  notice,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initialDate: string;
  initialNote: string;
  notice: string | null;
  submitLabel: string;
  onSubmit: (date: string | null, note: string | null) => Promise<void>;
  onCancel: () => void;
}) {
  const id = useId();
  const [date, setDate] = useState(initialDate);
  const [note, setNote] = useState(initialNote);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(notice);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit(date === '' ? null : date, note.trim() === '' ? null : note.trim());
    } catch (e) {
      setError(textOf(e));
      setBusy(false);
    }
  };
  return (
    <form method="post" className="stack visit-form" onSubmit={(e) => void submit(e)} noValidate>
      <div className="field">
        <label htmlFor={`${id}-date`}>{m.marks_visit_date()}</label>
        <p id={`${id}-hint`} className="field__hint">
          {m.marks_visit_date_hint()}
        </p>
        <input
          id={`${id}-date`}
          type="date"
          value={date}
          max={new Date().toLocaleDateString('sv')} // client only: the form exists after the marks arrived
          aria-describedby={`${id}-hint`}
          onChange={(e) => setDate(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-note`}>{m.marks_visit_note()}</label>
        <textarea
          id={`${id}-note`}
          rows={3}
          maxLength={VISIT_NOTE_MAX}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      {error === null ? null : (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <div className="cluster">
        <button type="submit" className="button" disabled={busy}>
          {submitLabel}
        </button>
        <button type="button" className="button button--quiet" disabled={busy} onClick={onCancel}>
          {m.action_cancel()}
        </button>
      </div>
    </form>
  );
}

/** The one-step visit (P3g, shared with the wishlist): one `POST /me/visits` with no date, then the museum counts as visited. */
export async function logVisit(museumId: string): Promise<Visit> {
  const visit = await sendJson('POST', '/api/v1/me/visits', { museum_id: museumId, visited_on: null }, Visit);
  markVisited(museumId);
  return visit;
}

/** What the panel shows of the visit that was just logged. */
type Panel = { id: string; visitedOn: string | null; note: string | null };

/**
 * The museum page's two actions (P3g): "Ik ben hier geweest" logs a visit in one request (`visited_on` null), then a
 * panel shows its stamp with the way to a rating, a date or a note. A museum already visited shows "Bezocht", the
 * passport link and "Nog een bezoek". Member only: an empty slot on the server and in the first client render, and it
 * takes no room for a visitor without the `data-member` hint (A§15.1).
 */
export function VisitActions({ museum, locale }: { museum: MuseumDetail; locale: Locale }) {
  const wish = useWishlist(museum.id);
  const { marks } = wish;
  const signal = useReviewSignal();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [form, setForm] = useState<'none' | 'change' | 'again'>('none');
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // Focus follows the user's action: the status line when a panel opens, the button that opened a form when it closes.
  const [opened, setOpened] = useState(0);
  const [back, setBack] = useState<{ n: number; to: 'change' | 'again' } | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const againButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (opened > 0) status.current?.focus();
  }, [opened]);
  useEffect(() => {
    if (back !== null) (back.to === 'change' ? changeButton : againButton).current?.focus();
  }, [back]);

  const logged = (visit: Visit) => {
    offerReview(visit.id);
    setPanel({ id: visit.id, visitedOn: visit.visited_on, note: visit.note });
    setForm('none');
    setNotice(null);
    setOpened((n) => n + 1);
  };
  const logOne = async () => {
    setBusy(true);
    setFailed(null);
    try {
      logged(await logVisit(museum.id));
    } catch (error) {
      // The marks were stale (another tab logged an undated visit): the date-and-note form takes over.
      if (error instanceof ApiError && error.status === 409) {
        setNotice(m.marks_visit_duplicate());
        setForm('again');
      } else setFailed(describeError(error, 'plain').text); // a 401 or a 429 has its own text
    } finally {
      setBusy(false);
    }
  };
  const logAgain = async (date: string | null, note: string | null) => {
    const body = VisitCreate.parse({ museum_id: museum.id, visited_on: date, note });
    const visit = await sendJson('POST', '/api/v1/me/visits', body, Visit);
    markVisited(museum.id);
    logged(visit);
  };
  const change = async (date: string | null, note: string | null) => {
    if (panel === null) return;
    const body = VisitPatch.parse({ visited_on: date, note });
    await sendJson('PATCH', `/api/v1/me/visits/${panel.id}`, body);
    setPanel({ id: panel.id, visitedOn: body.visited_on ?? null, note: body.note ?? null });
    visitChanged();
    setForm('none');
    setBack((b) => ({ n: (b?.n ?? 0) + 1, to: 'change' }));
  };
  const notNow = () => {
    setPanel(null);
    setForm('none');
    dismissVisit();
    setBack((b) => ({ n: (b?.n ?? 0) + 1, to: 'again' }));
  };
  const closeForm = (to: 'change' | 'again') => {
    setForm('none');
    setNotice(null);
    setBack((b) => ({ n: (b?.n ?? 0) + 1, to }));
  };

  const visited = marks?.visited.has(museum.id) === true;
  const slug = museum.province_code === null ? undefined : provinceSlugOf(museum.province_code);
  const wishlist = (
    <>
      <button
        type="button"
        className="button button--quiet"
        aria-pressed={wish.wanted}
        disabled={wish.busy}
        onClick={wish.toggle}
      >
        <IconBookmark /> {m.filter_wishlist()}
      </button>
      {wish.failed ? (
        <span role="alert" className="form-error">
          {m.marks_failed()}
        </span>
      ) : null}
    </>
  );

  return (
    <div className="visit-actions">
      {marks === undefined ? null : panel !== null ? (
        <>
          <div className="visit-panel stack">
            <p ref={status} role="status" tabIndex={-1} className="visit-panel__status">
              {m.marks_visit_saved()}
            </p>
            <div className="visit-panel__stamp">
              <VisitStamp
                id={panel.id}
                visitedOn={panel.visitedOn}
                province={museum.province_code}
                category={museum.categories[0] ?? 'other'}
              />
              <p>
                {slug === undefined ? m.stamp_country() : PROVINCE_NAME[slug]()}
                {' · '}
                {panel.visitedOn === null ? m.stamp_undated() : formatDate(panel.visitedOn, locale)}
              </p>
            </div>
            {form === 'change' ? (
              <DateNoteForm
                initialDate={panel.visitedOn ?? ''}
                initialNote={panel.note ?? ''}
                notice={null}
                submitLabel={m.action_save()}
                onSubmit={change}
                onCancel={() => closeForm('change')}
              />
            ) : (
              <div className="cluster">
                {signal.hasReview || isClosed(museum.closed_on) ? null : (
                  <button type="button" className="button" onClick={openReview}>
                    {m.marks_visit_review()}
                  </button>
                )}
                <button
                  ref={changeButton}
                  type="button"
                  className="button button--quiet"
                  onClick={() => setForm('change')}
                >
                  {m.marks_visit_change()}
                </button>
                <button type="button" className="button button--quiet" onClick={notNow}>
                  {m.marks_visit_not_now()}
                </button>
              </div>
            )}
          </div>
          <div className="cluster">{wishlist}</div>
        </>
      ) : (
        <>
          {form === 'again' ? (
            <DateNoteForm
              initialDate=""
              initialNote=""
              notice={notice}
              submitLabel={m.marks_visit_submit()}
              onSubmit={logAgain}
              onCancel={() => closeForm('again')}
            />
          ) : null}
          <div className="cluster">
            {visited ? (
              <>
                <span className="badge badge--visited">
                  <IconStamp /> {m.marks_visited()}
                </span>
                <Link href={pathOf({ page: 'shell', locale, app: 'passport' })}>{m.welcome_to_passport()}</Link>
                {form === 'again' ? null : (
                  <button
                    ref={againButton}
                    type="button"
                    className="button button--quiet"
                    onClick={() => setForm('again')}
                  >
                    {m.marks_visit_again()}
                  </button>
                )}
              </>
            ) : form === 'again' ? null : (
              <button ref={againButton} type="button" className="button" disabled={busy} onClick={() => void logOne()}>
                <IconStamp /> {m.marks_visit_one()}
              </button>
            )}
            {wishlist}
            {failed === null ? null : (
              <span role="alert" className="form-error">
                {failed}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
