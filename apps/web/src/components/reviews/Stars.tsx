import { useId } from 'react';
import { m } from '../../paraglide/messages.js';

// The same path as IconStar; it spans x 3.2 to 20.8 of its 24-unit cell.
const STAR = 'M12 3l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 16.9 6.6 19.8l1.1-6.1L3.2 9.4l6.1-.8z';

/** Five stars, filled up to `value` (0 to 5, may be fractional). Decorative: the rating is always text beside it. */
export function StarRow({ value }: { value: number }) {
  const id = useId();
  const full = Math.floor(value);
  const fraction = value - full;
  // Clip width in the cell's units, one decimal; only the fifth cell of "4.2" or the fourth of "3.5" is partial.
  const clip = Number((3.2 + fraction * 17.6).toFixed(1));
  return (
    <svg className="star-row" viewBox="0 0 120 24" width="110" height="22" aria-hidden="true" focusable="false">
      {[0, 1, 2, 3, 4].map((i) => (
        <g key={i} transform={`translate(${i * 24} 0)`}>
          <path className="star-row__off" d={STAR} />
          {i < full ? (
            <path className="star-row__on" d={STAR} />
          ) : i === full && fraction > 0 ? (
            <>
              <clipPath id={`${id}-${i}`}>
                <rect x="0" y="0" width={clip} height="24" />
              </clipPath>
              <path className="star-row__on" d={STAR} clipPath={`url(#${id}-${i})`} />
            </>
          ) : null}
        </g>
      ))}
    </svg>
  );
}

/** A rating of 1 to 5: the star row and the text "4 van 5" beside it. */
export function Stars({ rating }: { rating: number }) {
  return (
    <span className="stars">
      <StarRow value={rating} />
      <span>{m.score_stars({ rating: String(rating) })}</span>
    </span>
  );
}
