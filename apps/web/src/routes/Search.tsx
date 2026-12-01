import { MuseumList, Provinces } from '@mjk/contracts';
import { Loading } from '../components/layout/Layout.tsx';
import { MuseumFilters } from '../components/museum/MuseumFilters.tsx';
import { MuseumResults } from '../components/museum/MuseumResults.tsx';
import { useApi } from '../lib/api.ts';
import { apiPath, type Route } from '../lib/routes.ts';
import { m } from '../paraglide/messages.js';

type SearchRoute = Extract<Route, { page: 'search' }>;

/** Its own component: the hooks run only when there is a `q` (apiPathsOf fetches nothing without one). */
function Results({ route }: { route: SearchRoute }) {
  const list = useApi(apiPath.museums(route.query), MuseumList);
  const provinces = useApi(apiPath.provinces, Provinces);
  if (list === undefined || provinces === undefined) return <Loading />;
  return (
    <div className="catalogue">
      <MuseumFilters route={route} provinces={provinces} />
      <div className="catalogue__results">
        <MuseumResults list={list} route={route} provinces={provinces} />
      </div>
    </div>
  );
}

export function Search({ route }: { route: SearchRoute }) {
  const hasQuery = new URLSearchParams(route.query).has('q');
  return (
    <>
      <h1>{m.page_search()}</h1>
      {hasQuery ? (
        <Results route={route} />
      ) : (
        <>
          <MuseumFilters route={route} provinces={null} />
          <p>{m.search_hint()}</p>
        </>
      )}
    </>
  );
}
