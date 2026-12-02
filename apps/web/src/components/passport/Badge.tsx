import { PROVINCE_CODES, type Progress } from '@mjk/contracts';
import { type Badge, badgesOf } from '../../lib/badges.ts';
import { formatCount, formatMonth } from '../../lib/format.ts';
import type { Locale } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { PROVINCE_NAME, provinceSlugOf } from '../museum/provinces.ts';

const ZIGZAG =
  'M50.0 4.0L60.4 11.4L73.0 10.2L78.3 21.7L89.8 27.0L88.6 39.6L96.0 50.0L88.6 60.4L89.8 73.0L78.3 78.3L73.0 89.8L60.4 88.6L50.0 96.0L39.6 88.6L27.0 89.8L21.7 78.3L10.2 73.0L11.4 60.4L4.0 50.0L11.4 39.6L10.2 27.0L21.7 21.7L27.0 10.2L39.6 11.4Z';

const MILESTONE_INK = { 10: 'blue', 25: 'red', 50: 'plum', 100: 'ochre' } as const;

const inkOf = (b: Badge) => (b.kind === 'milestone' ? MILESTONE_INK[b.n] : b.kind === 'province' ? 'teal' : 'violet');

/** The seal: decorative, the badge's name and state are the text beside it. */
export function BadgeSeal({ badge }: { badge: Badge }) {
  const big =
    badge.kind === 'milestone'
      ? String(badge.n)
      : badge.kind === 'province'
        ? badge.code.slice(3)
        : String(PROVINCE_CODES.length);
  const small =
    badge.kind === 'milestone'
      ? m.badge_seal_museums()
      : badge.kind === 'province'
        ? m.badge_seal_complete()
        : m.badge_seal_provinces();
  return (
    <svg
      className={`badge-seal badge-seal--${badge.earned ? 'earned' : 'open'} badge-ink--${inkOf(badge)}`}
      viewBox="0 0 100 100"
      aria-hidden="true"
      focusable="false"
    >
      {badge.earned ? (
        <>
          <path className="badge-seal__shape" d={ZIGZAG} />
          <circle className="badge-seal__ring" cx="50" cy="50" r="33" strokeWidth="1.4" />
        </>
      ) : (
        <path
          className="badge-seal__outline"
          d={ZIGZAG}
          strokeWidth="2.4"
          strokeLinejoin="round"
          strokeDasharray="6 5"
        />
      )}
      <text className="badge-seal__text" x="50" y="55" textAnchor="middle" fontSize="22" fontWeight="700">
        {big}
      </text>
      <text className="badge-seal__text" x="50" y="68" textAnchor="middle" fontSize="7.5" fontWeight="700">
        {small}
      </text>
    </svg>
  );
}

function nameOf(b: Badge): string {
  if (b.kind === 'milestone') return m.badge_milestone({ n: b.n });
  if (b.kind === 'all_provinces') return m.badge_all_provinces();
  const slug = provinceSlugOf(b.code);
  return m.badge_province({ province: slug ? PROVINCE_NAME[slug]() : b.code });
}

/** The badges section of the passport and the profile. Renders nothing when there is no badge. */
export function BadgeSection({ progress, locale }: { progress: Progress; locale: Locale }) {
  const badges = badgesOf(progress);
  if (badges.length === 0) return null;
  const list = progress.list;
  return (
    <section aria-labelledby="badges-h" className="badges">
      <h2 id="badges-h">{m.badges_h()}</h2>
      <ul className="badges__list">
        {badges.map((b) => (
          <li key={b.kind === 'milestone' ? b.n : b.kind === 'province' ? b.code : b.kind} className="badges__item">
            <BadgeSeal badge={b} />
            <span className="badges__name">{nameOf(b)}</span>
            <span className="badges__state">
              {b.earned ? m.badge_earned() : m.badge_to_go({ n: formatCount(b.toGo, locale) })}
            </span>
          </li>
        ))}
      </ul>
      {list && badges.some((b) => b.kind !== 'milestone') ? (
        <p className="badges__date">{m.progress_list_date({ month: formatMonth(list.published_on, locale) })}</p>
      ) : null}
    </section>
  );
}
