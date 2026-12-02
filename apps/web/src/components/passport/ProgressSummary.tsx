import { PROVINCE_CODES, type Progress } from '@mjk/contracts';
import { formatCount, formatMonth } from '../../lib/format.ts';
import { type Locale, PROVINCE_SLUGS, type ProvinceSlug } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { PROVINCE_NAME } from '../museum/provinces.ts';

// A member's progress (A§10): N of the Museumkaart list, always with the list's date (A§7.5), the
// all-time count, the newest year and the provinces reached. Shared by the public profile and the
// passport page. No clock: "in {year}" names the newest year in the data, so server render and
// hydration agree around New Year.

type List = NonNullable<Progress['list']>;

export function ProgressSummary({ progress, locale }: { progress: Progress; locale: Locale }) {
  const { list, all_time, years } = progress;
  const year = years.length === 0 ? undefined : years.reduce((a, b) => (b.year > a.year ? b : a));
  const reached = list === null ? 0 : list.provinces.filter((p) => p.code !== null && p.visited >= 1).length;
  const month = list === null ? '' : formatMonth(list.published_on, locale);
  return (
    <div className="card progress-card stack">
      <p className="progress-card__big">{formatCount(list === null ? all_time : list.visited, locale)}</p>
      {list === null ? (
        <p>{m.progress_visited()}</p>
      ) : (
        <>
          <p>{m.progress_of_n({ n: formatCount(list.n, locale) })}</p>
          <p className="muted">{m.progress_list_date({ month })}</p>
          {list.n === 0 ? null : (
            <progress
              className="progress-bar"
              max={list.n}
              value={list.visited}
              aria-label={m.progress_bar_label({
                visited: formatCount(list.visited, locale),
                n: formatCount(list.n, locale),
                month,
              })}
            />
          )}
        </>
      )}
      <dl className="progress-figures">
        <div>
          <dt>{m.progress_all_time()}</dt>
          <dd>{formatCount(all_time, locale)}</dd>
        </div>
        {year === undefined ? null : (
          <div>
            <dt>{m.progress_in_year({ year: String(year.year) })}</dt>
            <dd>{formatCount(year.museums, locale)}</dd>
          </div>
        )}
        {list === null ? null : (
          <div>
            <dt>{m.progress_provinces({ n: formatCount(PROVINCE_CODES.length, locale) })}</dt>
            <dd>{formatCount(reached, locale)}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

/** One row per province of the list, with its bar; the "unknown province" row is left out. */
export function ProvinceGrid({ list, locale }: { list: List; locale: Locale }) {
  const rows = (Object.keys(PROVINCE_SLUGS) as ProvinceSlug[]).flatMap((slug) => {
    const p = list.provinces.find((q) => q.code === PROVINCE_SLUGS[slug]);
    return p === undefined ? [] : [{ slug, p }];
  });
  const month = formatMonth(list.published_on, locale);
  return (
    <section className="stack" aria-labelledby="progress-provinces">
      <h2 id="progress-provinces">{m.provinces_h()}</h2>
      <p className="muted">{m.progress_list_date({ month })}</p>
      <ul className="plain-list province-grid">
        {rows.map(({ slug, p }) => {
          const province = PROVINCE_NAME[slug]();
          const visited = formatCount(p.visited, locale);
          const n = formatCount(p.n, locale);
          return (
            <li key={slug} className="province-grid__row">
              <span>{province}</span>
              <span className="province-grid__count">
                {visited} / {n}
              </span>
              {p.n === 0 ? null : (
                <progress
                  className="progress-bar"
                  max={p.n}
                  value={p.visited}
                  aria-label={m.profile_progress_province({ province, visited, n })}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
