import type { Category, ProvinceCode, PublicVisit, Stamp } from '@mjk/contracts';
import { formatDate, formatMonth } from '../../lib/format.ts';
import { museumName } from '../../lib/names.ts';
import { Link } from '../../lib/router.tsx';
import { type Locale, pathOf } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { PROVINCE_NAME, provinceSlugOf } from '../museum/provinces.ts';
import { VisitStamp } from './VisitStamp.tsx';

export type StampItem = {
  key: string;
  seed: string;
  visitedOn: string | null;
  museum: { slug: string | null; name: string; name_en: string | null };
  province: ProvinceCode | null;
  category: Category;
};

export const stampsOfMe = (stamps: Stamp[]): StampItem[] =>
  stamps.map((s) => ({
    key: s.visit_id,
    seed: s.visit_id,
    visitedOn: s.visited_on,
    museum: s.museum,
    province: s.province_code,
    category: s.categories[0] ?? 'other',
  }));

/** The profile shows the first three public visits, by month only. */
export const stampsOfProfile = (items: PublicVisit[]): StampItem[] =>
  items.slice(0, 3).map((v) => ({
    key: v.museum.slug + (v.visited_month ?? ''),
    seed: v.museum.slug + (v.visited_month ?? ''),
    visitedOn: v.visited_month,
    museum: v.museum,
    province: v.museum.province_code,
    category: v.museum.categories[0] ?? 'other',
  }));

const dateOf = (iso: string, locale: Locale) =>
  iso.length === 7 ? formatMonth(`${iso}-01`, locale) : formatDate(iso, locale);

export function LastStamps({
  stamps,
  locale,
  allHref,
}: {
  stamps: readonly StampItem[];
  locale: Locale;
  allHref?: string | undefined;
}) {
  if (stamps.length === 0) return null;
  return (
    <section aria-labelledby="stamps-h" className="last-stamps">
      <h2 id="stamps-h">{m.stamps_h()}</h2>
      <ul className="last-stamps__list">
        {stamps.map((s) => {
          const name = museumName(s.museum, locale);
          const slug = s.province ? provinceSlugOf(s.province) : undefined;
          return (
            <li key={s.key} className="last-stamps__item">
              <VisitStamp id={s.seed} visitedOn={s.visitedOn} province={s.province} category={s.category} />
              <span className="last-stamps__name">
                {s.museum.slug !== null ? (
                  <Link href={pathOf({ page: 'museum', locale, slug: s.museum.slug })}>{name}</Link>
                ) : (
                  name
                )}
              </span>
              <span className="last-stamps__meta">
                {s.visitedOn ? dateOf(s.visitedOn, locale) : m.passport_date_unknown()}
                {slug ? ` · ${PROVINCE_NAME[slug]()}` : ''}
              </span>
            </li>
          );
        })}
      </ul>
      {allHref ? (
        <p>
          <Link href={allHref} className="last-stamps__all">
            {m.stamps_all()}
          </Link>
        </p>
      ) : null}
    </section>
  );
}
