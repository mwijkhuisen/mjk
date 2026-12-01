import { licenceDeedUrl, licenceShortName, MuseumList, type MuseumListItem, type Provinces } from '@mjk/contracts';
import { useEffect, useState } from 'react';
import { getJson } from '../../lib/api.ts';
import { formatCount } from '../../lib/format.ts';
import { useMarks } from '../../lib/member.ts';
import { provinceName } from '../../lib/names.ts';
import { Link } from '../../lib/router.tsx';
import { chipsOf, type ListRoute, pageHref, provinceQuery, sortHrefs } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { Loading } from '../layout/Layout.tsx';
import { IconChevronLeft, IconChevronRight, IconCross, IconSort } from '../ui/icons.tsx';
import { CATEGORY_LABEL } from './categories.ts';
import { MuseumCard } from './MuseumCard.tsx';
import { ProvinceOutlines, placeOf } from './PlaceGraphic.tsx';

type Heading = 2 | 3;

/** The removable filters: one link per active filter that drops it. Labels are chosen by name, never by a computed key. */
function Chips({ route, list, provinces }: { route: ListRoute; list: MuseumList; provinces: Provinces }) {
  const chips = chipsOf(route);
  if (chips.length === 0) return null;
  const label = (param: (typeof chips)[number]['param'], value: string): string => {
    switch (param) {
      case 'q':
        return m.chip_q({ q: value });
      case 'province': {
        const province = provinces.items.find((p) => p.code === value);
        return province === undefined ? value : provinceName(province, route.locale);
      }
      case 'municipality':
        return list.items[0]?.municipality_name ?? value;
      case 'category':
        return Object.hasOwn(CATEGORY_LABEL, value) ? CATEGORY_LABEL[value as keyof typeof CATEGORY_LABEL]() : value;
      case 'mk':
        return m.mk_participating();
      case 'min_rating':
        return m.chip_min_rating({ n: value });
      case 'kid_friendly':
        return m.score_aspect_kid_friendly();
    }
  };
  return (
    <ul className="chips" aria-label={m.filters_active()}>
      {chips.map((chip) => {
        const text = label(chip.param, chip.value);
        return (
          <li key={chip.param}>
            <Link href={chip.href} aria-label={m.chip_remove({ filter: text })}>
              {text} <IconCross />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** The count, and (when the order can be chosen) the two sort links on the same line. */
function ResultsLine({ route, total, sortable }: { route: ListRoute; total: number; sortable: boolean }) {
  const sorts = sortable ? sortHrefs(route) : null;
  return (
    <div className="results-line">
      <p className="results-line__total">{m.list_total({ count: formatCount(total, route.locale) })}</p>
      {sorts === null ? null : (
        <nav className="sort" aria-label={m.sort_nav()}>
          <span className="sort__label">
            <IconSort /> {m.sort_label()}
          </span>
          <Link href={sorts.rank} aria-current={sorts.current === 'rank' ? 'true' : undefined}>
            {m.sort_rank()}
          </Link>
          <Link href={sorts.name} aria-current={sorts.current === 'name' ? 'true' : undefined}>
            {m.sort_name()}
          </Link>
        </nav>
      )}
    </div>
  );
}

/** Where you are ("21–40 van 1.336") with previous and next; nothing when everything fits on one page. */
function Pager({ route, list }: { route: ListRoute; list: MuseumList }) {
  if (list.offset === 0 && list.next_cursor === null) return null;
  const from = formatCount(list.offset + 1, route.locale);
  const to = formatCount(list.offset + list.items.length, route.locale);
  return (
    <nav className="pager" aria-label={m.pager_nav()}>
      {list.offset > 0 ? (
        <Link href={pageHref(route, list.prev_cursor)} rel="prev">
          <IconChevronLeft /> {m.pager_prev()}
        </Link>
      ) : null}
      {/* A page past the end (a stale cursor) has no position, only the way back. */}
      {list.items.length === 0 ? null : (
        <span className="pager__position">
          {m.pager_position({ from, to, total: formatCount(list.total, route.locale) })}
        </span>
      )}
      {list.next_cursor === null ? null : (
        <Link className="pager__next" href={pageHref(route, list.next_cursor)} rel="next">
          {m.pager_next()} <IconChevronRight />
        </Link>
      )}
    </nav>
  );
}

/** Under the results whenever a card draws a province outline (CBS and PDOK data, CC BY 4.0). */
function OutlinesCredit({ items }: { items: readonly MuseumListItem[] }) {
  if (!items.some((item) => placeOf(item) !== null)) return null;
  const href = licenceDeedUrl('cc-by-4.0');
  const name = licenceShortName('cc-by-4.0');
  return (
    <p className="outlines-credit">
      {m.outlines_credit()}
      {href === null || name === null ? null : (
        <>
          {' · '}
          <a href={href} rel="noopener noreferrer">
            {name}
          </a>
        </>
      )}
    </p>
  );
}

function Cards({
  items,
  locale,
  heading,
}: {
  items: readonly MuseumListItem[];
  locale: ListRoute['locale'];
  heading: Heading;
}) {
  return items.length === 0 ? (
    <p>{m.list_empty()}</p>
  ) : (
    <ul className="card-list">
      {items.map((museum) => (
        <li key={museum.id}>
          <MuseumCard museum={museum} locale={locale} heading={heading} />
        </li>
      ))}
    </ul>
  );
}

// A member's own filters ("bezocht", "nog niet bezocht", "op mijn verlanglijst"): client state, shown
// only once the marks are known (A§15.1), and never in the URL (`KEPT` in lib/routes.ts is unchanged).
// Their slot is rendered for everyone, empty until then, so the list below never shifts.
// ponytail: a new search or province navigation remounts the page and resets them.
type Filter = { visited: 'all' | 'yes' | 'no'; wishlist: boolean };
const OFF: Filter = { visited: 'all', wishlist: false };

function MarkFilters({ filter, onChange }: { filter: Filter; onChange: (filter: Filter) => void }) {
  const radio = (value: Filter['visited'], label: string) => (
    <label>
      <input
        type="radio"
        name="marks-visited"
        checked={filter.visited === value}
        onChange={() => onChange({ ...filter, visited: value })}
      />{' '}
      {label}
    </label>
  );
  return (
    <fieldset className="marks-filter">
      <legend>{m.filter_mine()}</legend>
      {radio('all', m.filter_all())}
      {radio('yes', m.marks_visited())}
      {radio('no', m.filter_not_visited())}
      <label>
        <input
          type="checkbox"
          checked={filter.wishlist}
          onChange={(e) => onChange({ ...filter, wishlist: e.target.checked })}
        />{' '}
        {m.filter_wishlist()}
      </label>
    </fieldset>
  );
}

type Page = { key: string; items: MuseumListItem[]; total: number; next: string | null } | 'failed';

/** The page's own query (without its cursor) plus the filter, answered by `GET /me/museums`; "more" appends. */
function FilteredResults({ route, filter, heading }: { route: ListRoute; filter: Filter; heading: Heading }) {
  const query = new URLSearchParams(route.page === 'province' ? provinceQuery(route) : route.query);
  query.delete('cursor');
  if (filter.visited !== 'all') query.set('visited', filter.visited);
  if (filter.wishlist) query.set('wishlist', 'yes');
  const key = query.toString();
  const [page, setPage] = useState<Page | null>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    let live = true;
    getJson(`/api/v1/me/museums?${key}`, MuseumList).then(
      (l) => live && setPage({ key, items: l.items, total: l.total, next: l.next_cursor }),
      () => live && setPage('failed'),
    );
    return () => {
      live = false;
    };
  }, [key]);
  if (page === 'failed') return <p role="alert">{m.marks_failed()}</p>;
  if (page === null || page.key !== key) return <Loading />;
  const load = async () => {
    setMore(true);
    try {
      const l = await getJson(`/api/v1/me/museums?${key}&cursor=${encodeURIComponent(page.next ?? '')}`, MuseumList);
      setPage({ key, items: [...page.items, ...l.items], total: l.total, next: l.next_cursor });
    } catch {
      setPage('failed');
    } finally {
      setMore(false);
    }
  };
  return (
    <>
      <ResultsLine route={route} total={page.total} sortable={false} />
      <Cards items={page.items} locale={route.locale} heading={heading} />
      {page.next === null ? null : (
        <button type="button" className="button" disabled={more} onClick={() => void load()}>
          {m.filter_more()}
        </button>
      )}
      <OutlinesCredit items={page.items} />
    </>
  );
}

/**
 * The chips, the count with the sort links, the cards, the pager and the credit: shared by the list, map,
 * province and search pages. `heading` is the cards' level (3 where the page puts them under an `h2`).
 */
export function MuseumResults({
  list,
  route,
  provinces,
  heading = 2,
}: {
  list: MuseumList;
  route: ListRoute;
  provinces: Provinces;
  heading?: Heading;
}) {
  const marks = useMarks();
  const [filter, setFilter] = useState<Filter>(OFF);
  const filtered = marks !== undefined && (filter.visited !== 'all' || filter.wishlist);
  return (
    <>
      <ProvinceOutlines />
      <Chips route={route} list={list} provinces={provinces} />
      <div className="marks-filter-slot">
        {marks === undefined ? null : <MarkFilters filter={filter} onChange={setFilter} />}
      </div>
      {filtered ? (
        <FilteredResults route={route} filter={filter} heading={heading} />
      ) : (
        <>
          <ResultsLine route={route} total={list.total} sortable />
          <Cards items={list.items} locale={route.locale} heading={heading} />
          <Pager route={route} list={list} />
          <OutlinesCredit items={list.items} />
        </>
      )}
    </>
  );
}
