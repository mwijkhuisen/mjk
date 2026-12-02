import { MeProgress, MkList, MuseumList, Provinces, RecentReviews } from '@mjk/contracts';
import { Loading } from '../components/layout/Layout.tsx';
import { MuseumCard } from '../components/museum/MuseumCard.tsx';
import { provinceSlugOf } from '../components/museum/provinces.ts';
import { NearMe, useNearMe } from '../components/near-me/NearMe.tsx';
import { LastStamps, stampsOfMe } from '../components/passport/LastStamps.tsx';
import { useJson } from '../components/passport/MemberPage.tsx';
import { ProgressSummary } from '../components/passport/ProgressSummary.tsx';
import { VisitStamp } from '../components/passport/VisitStamp.tsx';
import { ReviewCard } from '../components/reviews/ReviewCard.tsx';
import { BetaNotice } from '../components/ui/BetaNotice.tsx';
import { IconSearch } from '../components/ui/icons.tsx';
import { useApi } from '../lib/api.ts';
import { formatCount } from '../lib/format.ts';
import { useMe } from '../lib/me.ts';
import { type MarkSets, useMarks } from '../lib/member.ts';
import { provinceName } from '../lib/names.ts';
import { GetForm, Link } from '../lib/router.tsx';
import { apiPath, type Locale, pathOf, type Route } from '../lib/routes.ts';
import { m } from '../paraglide/messages.js';

// The home page (A§15.1): ONE server-rendered document for everyone, signed in or not. The visitor's
// passport pitch is in it for everyone and `html[data-member]` hides it (CSS, set before the first
// paint); the member's block mounts only after hydration, once `/me/marks` has answered.

/** Fixed sample stamps for the pitch: no museum, no visit of anyone. */
const SAMPLE_STAMPS = [
  { id: '00000000-0000-4000-8000-000000000001', visitedOn: '2026-03-14', province: 'NL-NH', category: 'art' },
  { id: '00000000-0000-4000-8000-000000000002', visitedOn: '2026-06-02', province: 'NL-UT', category: 'history' },
  { id: '00000000-0000-4000-8000-000000000003', visitedOn: null, province: 'NL-GE', category: 'science_technology' },
] as const;

/**
 * The member's block: greeting, progress, newest stamps and the next museum on the wishlist. It renders once every
 * read has settled, so it fills its reserved slot in one step (A§15.1); a failed read leaves its part out, and a failed
 * /me leaves only the way to the passport (the slot is then not empty, so its reserved room goes).
 */
function HomeMember({ locale, marks }: { locale: Locale; marks: MarkSets }) {
  const { me, failed } = useMe();
  const progressRead = useJson('/api/v1/me/progress', MeProgress);
  const nextRead = useJson('/api/v1/me/museums?wishlist=yes&sort=name&limit=1', MuseumList);
  const settled = (read: { data: unknown; failed: boolean }) => read.data !== undefined || read.failed;
  if ((me === undefined && !failed) || !settled(progressRead) || !settled(nextRead)) return null;
  if (me?.user === null) return null; // signed out after all: that answer cleared the hint, so the slot reserves nothing
  const toPassport = (
    <Link className="home-link" href={pathOf({ page: 'shell', locale, app: 'passport' })}>
      {m.welcome_to_passport()}
    </Link>
  );
  if (me === undefined) return <p className="home-member-fallback">{toPassport}</p>;
  const progress = progressRead.data;
  const first = nextRead.data?.items[0];
  return (
    <section className="home-member stack" aria-labelledby="home-greeting">
      <h2 id="home-greeting">{m.home_greeting({ name: me.user.display_name })}</h2>
      {progress === undefined ? null : (
        <>
          <ProgressSummary progress={progress.progress} locale={locale} />
          <LastStamps stamps={stampsOfMe(progress.stamps)} locale={locale} />
        </>
      )}
      {first === undefined ? null : (
        <section className="stack" aria-labelledby="home-wishlist-h">
          <h2 id="home-wishlist-h">{m.home_wishlist_next_h()}</h2>
          <MuseumCard museum={first} locale={locale} heading={3} />
          <p>
            <Link className="home-link" href={pathOf({ page: 'shell', locale, app: 'wishlist' })}>
              {m.home_wishlist_all({ n: formatCount(marks.wishlist.size, locale) })}
            </Link>
          </p>
        </section>
      )}
      <p>{toPassport}</p>
    </section>
  );
}

/** The gate: `useMarks()` is undefined for a visitor, on the server and until `/me/marks` answers, so HomeMember's reads start only for a member. */
function Member({ locale }: { locale: Locale }) {
  const marks = useMarks();
  return marks === undefined ? null : <HomeMember locale={locale} marks={marks} />;
}

const ignorePosition = () => {};

export function Home({ route }: { route: Extract<Route, { page: 'home' }> }) {
  const { locale } = route;
  const provinces = useApi(apiPath.provinces, Provinces);
  const mkList = useApi(apiPath.mkList, MkList);
  const recent = useApi(apiPath.recentReviews, RecentReviews);
  // Near me without a map: the results list is the answer, so the rounded position goes nowhere (P3i's hook).
  const near = useNearMe(ignorePosition);
  if (provinces === undefined || mkList === undefined || recent === undefined) return <Loading />;
  return (
    <div className="stack home">
      <h1>{m.home_heading()}</h1>
      <p>{m.home_intro()}</p>
      <GetForm action={pathOf({ page: 'search', locale, query: '' })} className="cluster">
        <div className="field">
          <label htmlFor="home-q">{m.field_q()}</label>
          <input id="home-q" name="q" type="search" />
        </div>
        <button type="submit" className="button">
          <IconSearch /> {m.action_search()}
        </button>
      </GetForm>
      <div className="cluster home-actions">
        <NearMe near={near} locale={locale} />
        <Link className="home-link" href={pathOf({ page: 'map', locale, query: '' })}>
          {m.home_map()}
        </Link>
        {mkList.list === null ? null : (
          <Link className="home-link" href={pathOf({ page: 'museums', locale, query: 'mk=participating' })}>
            {m.home_mk_museums()}
          </Link>
        )}
      </div>
      {/* The same empty slot for everyone; under html[data-member] it keeps the block's room until it mounts (A§15.1). */}
      <div className="home-member-slot">
        <Member locale={locale} />
      </div>
      <section className="home-pitch stack" aria-labelledby="home-pitch-h">
        <h2 id="home-pitch-h">{m.home_pitch_h()}</h2>
        <div className="home-pitch__stamps" aria-hidden="true">
          {SAMPLE_STAMPS.map((s) => (
            <VisitStamp key={s.id} id={s.id} visitedOn={s.visitedOn} province={s.province} category={s.category} />
          ))}
        </div>
        <p>{m.home_pitch_text()}</p>
        <BetaNotice />
        <p>
          <Link className="home-link" href={`${pathOf({ page: 'legal', locale, doc: 'about' })}#passport`}>
            {m.passport_how()}
          </Link>
        </p>
      </section>
      {recent.items.length === 0 ? null : (
        <section className="home-reviews stack" aria-labelledby="home-reviews-h">
          <h2 id="home-reviews-h">{m.home_recent_h()}</h2>
          <div className="home-reviews__list">
            {recent.items.map((review) => (
              <ReviewCard key={review.id} review={review} locale={locale} showMuseum />
            ))}
          </div>
        </section>
      )}
      <section className="stack" aria-labelledby="home-provinces-h">
        <h2 id="home-provinces-h">{m.home_provinces()}</h2>
        <ul className="home-provinces">
          {provinces.items.map((province) => {
            const slug = provinceSlugOf(province.code);
            const name = provinceName(province, locale);
            return (
              <li key={province.code}>
                {slug === undefined ? (
                  name
                ) : (
                  <Link className="home-link" href={pathOf({ page: 'province', locale, province: slug, query: '' })}>
                    {name}
                  </Link>
                )}{' '}
                <span className="muted">({formatCount(province.museum_count, locale)})</span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
