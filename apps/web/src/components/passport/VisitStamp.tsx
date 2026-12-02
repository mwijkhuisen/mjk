import type { Category, ProvinceCode } from '@mjk/contracts';
import { useId } from 'react';
import { m } from '../../paraglide/messages.js';
import { PROVINCE_NAME, provinceSlugOf } from '../museum/provinces.ts';

/** −7…−1 or 1…7 whole degrees from the visit id: the same on the server and the client, never random. */
export const turnOf = (id: string): number => {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 14;
  return h < 7 ? h - 7 : h - 6;
};

/**
 * "3 MRT 2026" from `YYYY-MM-DD`, "MRT 2026" from `YYYY-MM` (a public profile), by splitting the string: no `Date`
 * or `Intl`, whose month names differ per engine.
 */
const dateText = (iso: string): string => {
  const [year, month, day] = iso.split('-');
  const name = m.stamp_months().split(' ')[Number(month) - 1] ?? '';
  return day === undefined ? `${name} ${year}` : `${Number(day)} ${name} ${year}`;
};

/** A decorative postmark for one visit (the same facts are text beside it). */
export function VisitStamp({
  id,
  visitedOn,
  province,
  category,
}: {
  id: string;
  visitedOn: string | null;
  province: ProvinceCode | null;
  category: Category;
}) {
  const arcId = `${useId()}arc`;
  const slug = province ? provinceSlugOf(province) : undefined;
  const place = (slug ? PROVINCE_NAME[slug]() : m.stamp_country()).toUpperCase();
  return (
    <svg className={`visit-stamp ink--${category}`} viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <g transform={`rotate(${turnOf(id)} 50 50)`}>
        <defs>
          <path id={arcId} d="M 13.5 50 A 36.5 36.5 0 0 1 86.5 50" fill="none" />
        </defs>
        <circle cx="50" cy="50" r="45" strokeWidth="3.2" />
        <circle cx="50" cy="50" r="28.5" strokeWidth="1.2" />
        <path d="M22.70 39H77.30M22.70 61H77.30" strokeWidth="1.2" />
        <text textAnchor="middle" fontSize="8.4" fontWeight="700" letterSpacing="0.6">
          <textPath href={`#${arcId}`} startOffset="50%">
            {place}
          </textPath>
        </text>
        <circle className="visit-stamp__dot" cx="42" cy="72.5" r="1.7" />
        <circle className="visit-stamp__dot" cx="50" cy="74.2" r="1.7" />
        <circle className="visit-stamp__dot" cx="58" cy="72.5" r="1.7" />
        {visitedOn ? (
          <text x="50" y="52.9" textAnchor="middle" fontSize="7.6" fontWeight="700">
            {dateText(visitedOn)}
          </text>
        ) : (
          <text
            className="visit-stamp__date--undated"
            x="50"
            y="52.9"
            textAnchor="middle"
            fontSize="7.6"
            fontWeight="700"
          >
            {m.stamp_undated()}
          </text>
        )}
      </g>
    </svg>
  );
}
