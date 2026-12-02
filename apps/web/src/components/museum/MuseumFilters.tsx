import { CATEGORIES, type Provinces, Suggest } from '@mjk/contracts';
import { useEffect, useState } from 'react';
import { getJson } from '../../lib/api.ts';
import { provinceName } from '../../lib/names.ts';
import { GetForm, Link } from '../../lib/router.tsx';
import { chipsOf, clearHref, type ListRoute, pathOf } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { IconFilter, IconSearch } from '../ui/icons.tsx';
import { CATEGORY_LABEL } from './categories.ts';

const SUGGEST_MIN = 2;
const SUGGEST_DELAY_MS = 200;

/**
 * The search field with museum-name suggestions. Without JavaScript (and in the server render) it is a plain
 * field with an empty datalist; after hydration, what is typed fills the datalist from `GET /museums/suggest`
 * (debounced, the previous request aborted, a failure ignored).
 */
function QueryField({ id, label, value }: { id: string; label: string; value: string }) {
  const [term, setTerm] = useState('');
  const [names, setNames] = useState<{ slug: string; name: string }[]>([]);
  useEffect(() => {
    const q = term.trim();
    if (q.length < SUGGEST_MIN) {
      setNames([]);
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(() => {
      getJson(`/api/v1/museums/suggest?q=${encodeURIComponent(q)}`, Suggest, (input, init) =>
        fetch(input, { ...init, signal: abort.signal }),
      ).then(
        (found) => setNames(found.items),
        () => {},
      );
    }, SUGGEST_DELAY_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [term]);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name="q"
        type="search"
        list={`${id}-names`}
        defaultValue={value}
        onInput={(e) => setTerm(e.currentTarget.value)}
      />
      <datalist id={`${id}-names`}>
        {names.map((n) => (
          <option key={n.slug} value={n.name} />
        ))}
      </datalist>
    </div>
  );
}

/**
 * The filter form of the list, map, province and search pages: one GET form to the page's own path (no
 * JavaScript needed). The fields sit in a `<details>` behind "Filters · n" until 64rem, where they are an
 * always-open side column. `provinces` is null on a search page without `q`: the form is only the search field.
 */
export function MuseumFilters({ route, provinces }: { route: ListRoute; provinces: Provinces | null }) {
  const query = new URLSearchParams(route.query);
  const searchPage = route.page === 'search';
  const field = (name: string) => query.get(name) ?? '';
  // "Filters · 2" with active filters; just "Filters" without (a 0 reads as a fault).
  const active = chipsOf(route).length;
  return (
    <GetForm
      action={pathOf(route.page === 'map' ? { page: 'map', locale: route.locale, query: '' } : { ...route, query: '' })}
      className="filters"
    >
      {searchPage ? (
        <div className="filters__search cluster">
          <QueryField id="s-q" label={m.field_q()} value={field('q')} />
          <button type="submit" className="button">
            <IconSearch /> {m.action_search()}
          </button>
        </div>
      ) : null}
      {provinces === null ? null : (
        <details className="filters-panel">
          <summary className="filters-panel__button">
            <IconFilter /> {active === 0 ? m.filters_heading() : m.filters_button({ count: active })}
          </summary>
          <div className="filters-panel__body">
            <h2 className="filters-panel__heading">{m.filters_heading()}</h2>
            {searchPage ? null : <QueryField id="f-q" label={m.filters_search()} value={field('q')} />}
            {route.page === 'province' ? null : (
              <div className="field">
                <label htmlFor="f-province">{m.field_province()}</label>
                <select id="f-province" name="province" defaultValue={field('province')}>
                  <option value="">{m.option_all()}</option>
                  {provinces.items.map((p) => (
                    <option key={p.code} value={p.code}>
                      {provinceName(p, route.locale)}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="field">
              <label htmlFor="f-category">{m.field_category()}</label>
              <select id="f-category" name="category" defaultValue={field('category')}>
                <option value="">{m.option_all()}</option>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABEL[c]()}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="f-min-rating">{m.score_filter_min()}</label>
              <select id="f-min-rating" name="min_rating" defaultValue={field('min_rating')}>
                <option value="">{m.option_all()}</option>
                <option value="1">{m.score_filter_plus({ n: '1' })}</option>
                <option value="2">{m.score_filter_plus({ n: '2' })}</option>
                <option value="3">{m.score_filter_plus({ n: '3' })}</option>
                <option value="4">{m.score_filter_plus({ n: '4' })}</option>
                <option value="5">{m.score_filter_five()}</option>
              </select>
            </div>
            <div className="filters-panel__checks">
              <label>
                <input
                  type="checkbox"
                  name="mk"
                  value="participating"
                  defaultChecked={query.get('mk') === 'participating'}
                />{' '}
                {m.field_mk()}
              </label>
              <label>
                <input
                  type="checkbox"
                  name="kid_friendly"
                  value="true"
                  defaultChecked={query.get('kid_friendly') === 'true'}
                />{' '}
                {m.score_filter_kid()}
              </label>
            </div>
            {/* A form sends only its fields: what it has no control for stays through a hidden one. */}
            {route.page !== 'search' && query.get('sort') === 'name' ? (
              <input type="hidden" name="sort" value="name" />
            ) : null}
            {query.has('municipality') ? (
              <input type="hidden" name="municipality" value={field('municipality')} />
            ) : null}
            <div className="filters-panel__actions">
              <button type="submit" className="button">
                {m.filters_show()}
              </button>
              <Link className="filters-panel__clear" href={clearHref(route)}>
                {m.filters_clear()}
              </Link>
            </div>
          </div>
        </details>
      )}
    </GetForm>
  );
}
