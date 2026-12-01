import { ASPECTS, type Aspect, type PublicReview } from '@mjk/contracts';
import { formatDay, formatMonth } from '../../lib/format.ts';
import { museumName } from '../../lib/names.ts';
import { Link } from '../../lib/router.tsx';
import { type Locale, pathOf } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { ReportLink } from '../moderation/ReportLink.tsx';
import { PhotoGrid } from '../photos/Picture.tsx';
import { IconUser } from '../ui/icons.tsx';
import { HowWeCheck } from './HowWeCheck.tsx';
import { RatingFold } from './RatingFold.tsx';
import { Stars } from './Stars.tsx';

const ASPECT_LABEL: Record<Aspect, () => string> = {
  collection: m.score_aspect_collection,
  presentation: m.score_aspect_presentation,
  kid_friendly: m.score_aspect_kid_friendly,
  accessibility: m.score_aspect_accessibility,
  facilities: m.score_aspect_facilities,
  value_for_money: m.score_aspect_value_for_money,
};

function Author({ review, locale }: { review: PublicReview; locale: Locale }) {
  const { author } = review;
  if (author.former_member) return m.review_former_member();
  // No name (a restricted profile, P3c review L3): a fixed "een lid", never an empty name before the separator.
  const name = author.display_name ?? m.review_a_member();
  // A banned member's name stays as text, never a link to a profile that no longer answers.
  return author.handle !== null && author.active ? (
    <Link href={pathOf({ page: 'profile', locale, handle: author.handle })}>{name}</Link>
  ) : (
    name
  );
}

// At most two letters: the first of the first and of the last word of the name; the user icon without a name.
function Initials({ review }: { review: PublicReview }) {
  const { author } = review;
  const words = author.former_member ? [] : (author.display_name ?? '').split(/\s+/).filter(Boolean);
  const first = (w: string | undefined) => (w === undefined ? '' : (Array.from(w)[0] ?? '').toUpperCase());
  const letters = first(words[0]) + (words.length > 1 ? first(words[words.length - 1]) : '');
  return (
    <span className="review-avatar" aria-hidden="true">
      {letters === '' ? <IconUser /> : letters}
    </span>
  );
}

/**
 * One review (P3a, D17, N2; P3g): the initials, author and visit month, the rating as text with its stars, the body as
 * ONE text node (never markup, never `<br>`: CSS keeps its line breaks), the aspects that were set as labelled scores
 * and the photos. The whole card but the footer sits in the fold of its own museum (the profile's list spans many
 * museums); the footer has the review's own page, "Hoe wij reviews controleren" and the report link, with room for
 * votes and comments (P6a). `showMuseum`: the museum's name and link, for lists that span museums.
 */
export function ReviewCard({
  review,
  locale,
  showMuseum = false,
}: {
  review: PublicReview;
  locale: Locale;
  showMuseum?: boolean;
}) {
  const aspects = ASPECTS.filter((a) => review[a] !== null);
  return (
    <article className="review-card stack">
      {showMuseum ? (
        <h3>
          <Link href={pathOf({ page: 'museum', locale, slug: review.museum.slug })}>
            {museumName(review.museum, locale)}
          </Link>
        </h3>
      ) : null}
      <RatingFold museumId={review.museum.id}>
        <div className="stack">
          <div className="review-head">
            <Initials review={review} />
            <p className="muted review-meta">
              <Author review={review} locale={locale} />
              {' · '}
              {review.visited_on === null
                ? m.review_visited()
                : m.review_visited_in({ month: formatMonth(review.visited_on, locale) })}
              {' · '}
              {m.review_written({ date: formatDay(review.created_at, locale) })}
              {review.edited_at === null ? null : (
                <>
                  {' · '}
                  {m.review_edited({ date: formatDay(review.edited_at, locale) })}
                </>
              )}
            </p>
          </div>
          <p>
            <Stars rating={review.rating} />
          </p>
          {review.body === null ? null : (
            <p className="review-body" dir="auto">
              {review.body}
            </p>
          )}
          {aspects.length === 0 ? null : (
            <ul className="review-aspects plain-list">
              {aspects.map((a) => (
                <li key={a}>
                  {ASPECT_LABEL[a]()}: <Stars rating={review[a] as number} />
                </li>
              ))}
            </ul>
          )}
          <PhotoGrid
            photos={review.photos}
            museum={museumName(review.museum, locale)}
            handle={review.author.handle}
            locale={locale}
          />
        </div>
      </RatingFold>
      <div className="cluster review-footer">
        <Link href={pathOf({ page: 'review', locale, id: review.id })}>{m.review_permalink()}</Link>
        <HowWeCheck locale={locale} />
        <ReportLink kind="review" id={review.id} locale={locale} />
      </div>
    </article>
  );
}
