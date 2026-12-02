import { MuseumList, type MuseumListItem } from '@mjk/contracts';
import { useCallback, useState } from 'react';
import { describeError } from '../components/auth/errors.ts';
import { Loading } from '../components/layout/Layout.tsx';
import { MuseumCard } from '../components/museum/MuseumCard.tsx';
import { logVisit } from '../components/museum/MuseumMarks.tsx';
import { LoadFailed, MemberPage, useJson } from '../components/passport/MemberPage.tsx';
import { ApiError, getJson } from '../lib/api.ts';
import { formatCount } from '../lib/format.ts';
import { markVisited, useMarks } from '../lib/member.ts';
import { Link } from '../lib/router.tsx';
import { type Locale, pathOf, type Route } from '../lib/routes.ts';
import { m } from '../paraglide/messages.js';

// The member's wishlist (A§10; the P3h design): the museums as catalogue cards, by name, 50 a page. The
// bookmark on a card removes the museum and, pressed again, puts it back; the card stays until a reload.
// "Ik ben hier geweest" logs a visit in one step, as on the museum page.

const PATH = '/api/v1/me/museums?wishlist=yes&sort=name&limit=50';

export function Wishlist({ route }: { route: Extract<Route, { page: 'shell' }> }) {
  return (
    <MemberPage route={route} title={m.page_wishlist()}>
      <WishlistBody locale={route.locale} />
    </MemberPage>
  );
}

type VisitState = { kind: 'idle' | 'busy' | 'saved' | 'duplicate'; error: string | null };

/** "Ik ben hier geweest" under a card; gone once the museum is visited, but its own status line stays. */
function VisitButton({ museum, locale }: { museum: MuseumListItem; locale: Locale }) {
  const marks = useMarks();
  const [state, setState] = useState<VisitState>({ kind: 'idle', error: null });
  const log = async () => {
    setState({ kind: 'busy', error: null });
    try {
      await logVisit(museum.id);
      setState({ kind: 'saved', error: null });
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        markVisited(museum.id); // another tab logged it already
        setState({ kind: 'duplicate', error: null });
      } else setState({ kind: 'idle', error: describeError(error, 'plain').text });
    }
  };
  if (marks === undefined) return null;
  const open = state.kind === 'idle' || state.kind === 'busy';
  return (
    <div className="wishlist-visit cluster">
      {open && !marks.visited.has(museum.id) ? (
        <button
          type="button"
          className="button button--quiet"
          disabled={state.kind === 'busy'}
          onClick={() => void log()}
        >
          {m.marks_visit_one()}
        </button>
      ) : null}
      <span role="status">
        {state.kind === 'saved' ? (
          <>
            {m.marks_visit_saved()}{' '}
            <Link href={pathOf({ page: 'museum', locale, slug: museum.slug })}>{m.marks_visit_review()}</Link>
          </>
        ) : state.kind === 'duplicate' ? (
          m.marks_visited()
        ) : null}
      </span>
      {state.error === null ? null : (
        <span role="alert" className="form-error">
          {state.error}
        </span>
      )}
    </div>
  );
}

/** The page from its data alone (a unit test renders it); `more` is the "Meer tonen" button's state, null without a next page. */
export function WishlistView({
  items,
  total,
  locale,
  more,
}: {
  items: readonly MuseumListItem[];
  total: number;
  locale: Locale;
  more: { busy: boolean; failed: boolean; onMore: () => void } | null;
}) {
  if (items.length === 0) {
    return (
      <>
        <p>{m.wishlist_empty()}</p>
        <p>
          <Link className="button" href={pathOf({ page: 'museums', locale, query: '' })}>
            {m.wishlist_empty_browse()}
          </Link>
        </p>
      </>
    );
  }
  return (
    <>
      <p className="muted">{m.wishlist_count({ n: formatCount(total, locale) })}</p>
      <ul className="card-list">
        {items.map((museum) => (
          <li key={museum.id} className="wishlist-item">
            <MuseumCard museum={museum} locale={locale} heading={2} />
            <VisitButton museum={museum} locale={locale} />
          </li>
        ))}
      </ul>
      {more === null ? null : (
        <>
          {more.failed ? (
            <p role="alert" className="form-error">
              {m.passport_load_failed()}
            </p>
          ) : null}
          <p>
            <button type="button" className="button button--quiet" disabled={more.busy} onClick={more.onMore}>
              {m.passport_more()}
            </button>
          </p>
        </>
      )}
    </>
  );
}

function WishlistBody({ locale }: { locale: Locale }) {
  const { data, failed, reload } = useJson(PATH, MuseumList);
  const [extra, setExtra] = useState<{ items: MuseumListItem[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const next = extra === null ? (data?.next_cursor ?? null) : extra.next;
  const onMore = useCallback(() => {
    if (next === null) return;
    setBusy(true);
    setMoreFailed(false);
    getJson(`${PATH}&cursor=${next}`, MuseumList).then(
      (page) => {
        setExtra((old) => ({ items: [...(old?.items ?? []), ...page.items], next: page.next_cursor }));
        setBusy(false);
      },
      () => {
        setMoreFailed(true);
        setBusy(false);
      },
    );
  }, [next]);

  if (failed) return <LoadFailed onRetry={reload} />;
  if (data === undefined) return <Loading />;
  return (
    <WishlistView
      items={[...data.items, ...(extra?.items ?? [])]}
      total={data.total}
      locale={locale}
      more={next === null ? null : { busy, failed: moreFailed, onMore }}
    />
  );
}
