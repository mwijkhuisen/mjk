import { MeProgress } from '@mjk/contracts';
import { Loading } from '../components/layout/Layout.tsx';
import { BadgeSection } from '../components/passport/Badge.tsx';
import { LastStamps, stampsOfMe } from '../components/passport/LastStamps.tsx';
import { LoadFailed, MemberPage, useJson } from '../components/passport/MemberPage.tsx';
import { ProgressSummary, ProvinceGrid } from '../components/passport/ProgressSummary.tsx';
import { Savings } from '../components/passport/Savings.tsx';
import { VisitLog } from '../components/passport/VisitLog.tsx';
import { useMe } from '../lib/me.ts';
import { Link } from '../lib/router.tsx';
import { type Locale, pathOf, type Route } from '../lib/routes.ts';
import { m } from '../paraglide/messages.js';

// The museum passport (A§10, A§15.1; the P3h design): progress, the provinces, the newest stamps, badges,
// € saved and the visit log. Nothing is known about the member before the browser has asked, so the
// server render is the heading and "Loading".

export function Passport({ route }: { route: Extract<Route, { page: 'shell' }> }) {
  return (
    <MemberPage route={route} title={m.page_passport()}>
      <PassportBody route={route} />
    </MemberPage>
  );
}

/** The page from its data alone (a unit test renders it): no fetch of its own besides the visit log's. */
export function PassportView({
  data,
  locale,
  shared,
  onChanged,
}: {
  data: MeProgress;
  locale: Locale;
  /** The member's profile shows the net saving (`settings.savings_public`). */
  shared: boolean;
  onChanged: () => void;
}) {
  const { progress, savings, stamps } = data;
  const welcome = pathOf({ page: 'shell', locale, app: 'welcome' });
  // An empty passport (S10): the progress card, then the way to the first stamp.
  if (progress.all_time === 0 && stamps.length === 0) {
    return (
      <div className="passport-page">
        <div className="passport-page__progress">
          <ProgressSummary progress={progress} locale={locale} />
        </div>
        <section className="passport-empty stack" aria-labelledby="passport-empty-h">
          <h2 id="passport-empty-h">{m.passport_empty_h()}</h2>
          <p>{m.passport_empty_text()}</p>
          <p>
            <Link className="button" href={welcome}>
              {m.passport_empty_tick()}
            </Link>
          </p>
          <p>
            <Link href={`${welcome}#import`}>{m.passport_empty_import()}</Link>
          </p>
        </section>
      </div>
    );
  }
  // From 64rem the saving sits beside the progress (CSS grid); the DOM keeps the phone's order.
  return (
    <div className="passport-page">
      <div className="passport-page__progress">
        <ProgressSummary progress={progress} locale={locale} />
      </div>
      {progress.list === null ? null : <ProvinceGrid list={progress.list} locale={locale} />}
      <LastStamps stamps={stampsOfMe(stamps)} locale={locale} allHref="#passport-visits" />
      <BadgeSection progress={progress} locale={locale} />
      <div className="passport-page__savings">
        <Savings
          savings={savings}
          locale={locale}
          shared={shared}
          shareHref={`${pathOf({ page: 'shell', locale, app: 'account' })}#account-passport`}
        />
      </div>
      <VisitLog locale={locale} onChanged={onChanged} />
      <p className="cluster">
        <Link href={welcome}>{m.passport_link_onboarding()}</Link>
        <Link href={`${pathOf({ page: 'shell', locale, app: 'account' })}#account-export`}>{m.export_h()}</Link>
      </p>
    </div>
  );
}

function PassportBody({ route }: { route: Extract<Route, { page: 'shell' }> }) {
  const { locale } = route;
  const { data, failed, reload } = useJson('/api/v1/me/progress', MeProgress);
  // The saving's note depends on the member's switch: wait for it so the page never says "only you" for a moment.
  const { me, failed: meFailed } = useMe();
  if (failed) return <LoadFailed onRetry={reload} />;
  if (data === undefined || (me === undefined && !meFailed)) return <Loading />;
  return (
    <PassportView data={data} locale={locale} shared={me?.user?.settings.savings_public === true} onChanged={reload} />
  );
}
