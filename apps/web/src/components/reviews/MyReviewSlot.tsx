import {
  ASPECTS,
  type Aspect,
  type MemberMuseum,
  MemberMuseum as MemberMuseumSchema,
  type MuseumDetail,
} from '@mjk/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getJson, sendJson } from '../../lib/api.ts';
import { formatDate } from '../../lib/format.ts';
import { useMarks } from '../../lib/member.ts';
import { museumName } from '../../lib/names.ts';
import type { Locale } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { OwnPhotoView, photoAlt } from '../photos/Picture.tsx';
import { ReviewForm } from './ReviewForm.tsx';
import { Stars } from './Stars.tsx';
import { currentSignal, isClosed, openAsked, resetSignal, setHasReview, useReviewSignal } from './signal.ts';

// The member's own review of this museum on its page (P3a): "Beoordeel <museum>" or their review with edit and
// delete, read from GET /me/museums/:slug once the marks say a member is signed in. Empty on the server and in the
// first client render, like MarkSlot (A§15.1), inside a wrapper that keeps a member's room for it (styles.css). A
// closed museum is read-only: no create, no edit; delete stays.

const ASPECT_LABEL: Record<Aspect, () => string> = {
  collection: () => m.review_form_aspect_collection(),
  presentation: () => m.review_form_aspect_presentation(),
  kid_friendly: () => m.review_form_aspect_kid_friendly(),
  accessibility: () => m.review_form_aspect_accessibility(),
  facilities: () => m.review_form_aspect_facilities(),
  value_for_money: () => m.review_form_aspect_value_for_money(),
};

type Props = { museum: MuseumDetail; locale: Locale };

export function MyReviewSlot(props: Props) {
  return (
    <div className="my-review-slot">
      <MyReview {...props} />
    </div>
  );
}

function MyReview({ museum, locale }: Props) {
  const marks = useMarks();
  const signal = useReviewSignal();
  const [mine, setMine] = useState<MemberMuseum | undefined>(undefined);
  const [mode, setMode] = useState<'view' | 'create' | 'edit'>('view');
  const [failed, setFailed] = useState(false);
  const section = useRef<HTMLElement>(null);
  // Only a request made while this slot is mounted opens its form; the store outlives the page (M2 of PR 82).
  const mark = useRef(currentSignal().open);
  const asked = openAsked(signal.open, mark.current);
  const signedIn = marks !== undefined;
  const closed = isClosed(museum.closed_on);

  const load = useCallback(() => {
    getJson(`/api/v1/me/museums/${museum.slug}`, MemberMuseumSchema).then(
      (data) => {
        setMine(data);
        setHasReview(data.review !== null);
      },
      () => setFailed(true),
    );
  }, [museum.slug]);
  // A new or changed visit (signal.visits) is fetched again so the picker lists it with its date.
  // biome-ignore lint/correctness/useExhaustiveDependencies: visits is the trigger
  useEffect(() => {
    if (signedIn) load();
  }, [signedIn, load, signal.visits]);
  useEffect(() => () => resetSignal(), []);
  // The visit panel's "Geef een beoordeling" asks for the form.
  // biome-ignore lint/correctness/useExhaustiveDependencies: signal.open is the trigger
  useEffect(() => {
    if (asked && !closed) setMode('create');
  }, [signal.open, closed]);

  // The visit panel's "Geef een beoordeling" opens the form: its heading takes the focus once it is rendered, which
  // may be only after the fetch that lists the just-logged visit (the "loading" branch below shows until then).
  const formShown =
    mode !== 'view' &&
    mine !== undefined &&
    (signal.visitId === null || mine.visits.some((v) => v.id === signal.visitId));
  // biome-ignore lint/correctness/useExhaustiveDependencies: signal.open is the trigger
  useEffect(() => {
    if (formShown && asked) section.current?.querySelector<HTMLElement>('.review-form h3')?.focus();
  }, [formShown, signal.open]);

  if (!signedIn) return null;
  const name = museumName(museum, locale);
  if (failed) return <p className="form-error">{m.review_mine_failed()}</p>;
  if (mine === undefined) return null;
  const { review, visits } = mine;
  const done = () => {
    setMode('view');
    load();
  };

  return (
    <section ref={section} className="stack my-review" aria-labelledby="my-review-h">
      <h2 id="my-review-h">{m.review_mine_h()}</h2>
      {mode !== 'view' && signal.visitId !== null && !visits.some((v) => v.id === signal.visitId) ? (
        <p aria-live="polite">{m.loading()}</p> // the fetch that lists the just-logged visit is still on its way
      ) : mode !== 'view' ? (
        <ReviewForm
          museum={museum}
          locale={locale}
          visits={visits}
          review={mode === 'edit' ? (review ?? undefined) : undefined}
          visitId={signal.visitId ?? undefined}
          onSaved={done}
          onDeleted={done}
          onCancel={() => setMode('view')}
        />
      ) : review !== null ? (
        <div className="card stack">
          <p>
            <strong>
              <Stars rating={review.rating} />
            </strong>
            {review.visited_on === null
              ? null
              : ` · ${m.review_mine_visited_on({ date: formatDate(review.visited_on, locale) })}`}
            {review.edited_at === null ? null : ` · ${m.review_mine_edited()}`}
          </p>
          <ul className="plain-list">
            {ASPECTS.map((a) =>
              review[a] === null ? null : (
                <li key={a}>
                  {ASPECT_LABEL[a]()}: {m.review_form_stars({ n: String(review[a]) })}
                </li>
              ),
            )}
          </ul>
          {review.body === null ? null : (
            <p className="review-body" dir="auto">
              {review.body}
            </p>
          )}
          {review.photos.length === 0 ? null : (
            <ul className="photo-grid plain-list">
              {review.photos.map((p) => (
                <li key={p.id}>
                  <OwnPhotoView photo={p} alt={photoAlt(p, name, null)} />
                </li>
              ))}
            </ul>
          )}
          <div className="cluster">
            {closed ? (
              <p className="field__hint">{m.review_mine_closed()}</p>
            ) : (
              <button type="button" className="button button--quiet" onClick={() => setMode('edit')}>
                {m.passport_edit()}
              </button>
            )}
            <DeleteReview id={review.id} onDone={done} />
          </div>
        </div>
      ) : visits.length === 0 ? (
        <p>{m.review_mine_needs_visit()}</p>
      ) : closed ? (
        <p>{m.review_mine_closed()}</p>
      ) : signal.visitId !== null ? null : ( // the visit panel owns the way to the form until "Niet nu"
        <button type="button" className="button" onClick={() => setMode('create')}>
          {m.review_mine_prompt({ name })}
        </button>
      )}
    </section>
  );
}

function DeleteReview({ id, onDone }: { id: string; onDone: () => void }) {
  // The delete of a closed museum's review has no form to hold it: its own confirm step, same call as the form's.
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      await sendJson('DELETE', `/api/v1/reviews/${id}`);
      onDone();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return asking ? (
    <>
      <button type="button" className="button" disabled={busy} onClick={() => void remove()}>
        {m.review_form_delete_sure()}
      </button>
      <button type="button" className="button button--quiet" onClick={() => setAsking(false)}>
        {m.action_cancel()}
      </button>
      {failed ? (
        <span role="alert" className="form-error">
          {m.review_err_gone()}
        </span>
      ) : null}
    </>
  ) : (
    <button type="button" className="button button--quiet" onClick={() => setAsking(true)}>
      {m.passport_delete()}
    </button>
  );
}
