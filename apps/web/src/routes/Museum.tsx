import { MuseumDetail, ReviewList } from '@mjk/contracts';
import type { ReactNode } from 'react';
import { Loading } from '../components/layout/Layout.tsx';
import { ClosureNote } from '../components/museum/ClosureNote.tsx';
import { CATEGORY_LABEL } from '../components/museum/categories.ts';
import { repeatsPlace } from '../components/museum/description.ts';
import { MuseumImage } from '../components/museum/MuseumImage.tsx';
import { MuseumkaartStatus } from '../components/museum/MuseumkaartStatus.tsx';
import { VisitActions } from '../components/museum/MuseumMarks.tsx';
import { MuseumThumb, ProvinceOutlines } from '../components/museum/PlaceGraphic.tsx';
import { PROVINCE_NAME, provinceSlugOf } from '../components/museum/provinces.ts';
import { ReportChange } from '../components/museum/ReportChange.tsx';
import { MyReviewSlot } from '../components/reviews/MyReviewSlot.tsx';
import { RatingFold } from '../components/reviews/RatingFold.tsx';
import { ReviewCard } from '../components/reviews/ReviewCard.tsx';
import { ScoreSummary } from '../components/reviews/ScoreSummary.tsx';
import { IconBuilding, IconExternal, IconMapPin } from '../components/ui/icons.tsx';
import { useApi } from '../lib/api.ts';
import { formatDay, formatMoney } from '../lib/format.ts';
import { museumName } from '../lib/names.ts';
import { Link } from '../lib/router.tsx';
import { apiPath, pathOf, type Route } from '../lib/routes.ts';
import { m } from '../paraglide/messages.js';

/** "—" with the reason: an unknown value is never silently blank (A§2, principle 4). */
function Unknown() {
  return (
    <>
      — <span className="muted">{m.fact_unknown()}</span>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** A link-out: the host as its text (data, not UI text), an icon and a hidden note for screen readers. */
function External({ href }: { href: string }) {
  return (
    <a href={href} rel="noopener noreferrer">
      {hostOf(href)} <IconExternal /> <span className="visually-hidden">{m.link_external()}</span>
    </a>
  );
}

export function Museum({ route }: { route: Extract<Route, { page: 'museum' }> }) {
  const museum = useApi(apiPath.museum(route.slug), MuseumDetail);
  // The two newest reviews load beside the museum; the section waits for them, the page does not.
  const latest = useApi(apiPath.museumReviewsLatest(route.slug), ReviewList);
  if (museum === undefined) return <Loading />;
  const { locale } = route;
  const name = museumName(museum, locale);
  const text = locale === 'en' ? (museum.description_en ?? museum.description_nl) : museum.description_nl;
  const provinceSlug = museum.province_code === null ? undefined : provinceSlugOf(museum.province_code);
  // Q3: a description that only repeats where the museum is says nothing the place line does not.
  const description = repeatsPlace(text, [
    museum.place,
    museum.municipality_name,
    ...(provinceSlug === undefined
      ? []
      : [PROVINCE_NAME[provinceSlug]({}, { locale: 'nl' }), PROVINCE_NAME[provinceSlug]({}, { locale: 'en' })]),
  ])
    ? null
    : text;
  const street = [museum.street, museum.house_number].filter((s) => s !== null).join(' ');
  const town = [museum.postcode, museum.place].filter((s) => s !== null).join(' ');
  const address = [street, town].filter((s) => s !== '');
  return (
    <article className="stack museum-page">
      <div className="museum-hero">
        {museum.image === null ? (
          <>
            <ProvinceOutlines />
            <MuseumThumb museum={museum} />
          </>
        ) : (
          <MuseumImage image={museum.image} museum={name} />
        )}
      </div>
      <h1>{name}</h1>
      {museum.place === null ? null : (
        <p className="muted">
          <IconMapPin /> {museum.place}
        </p>
      )}
      <p className="cluster">
        <span>
          <MuseumkaartStatus
            status={museum.museumkaart_status}
            listDate={museum.mk_list?.published_on}
            locale={locale}
            long
          />
        </span>
        {museum.registered ? (
          <span className="badge">
            <IconBuilding /> {m.museum_registered()}
          </span>
        ) : null}
      </p>
      <VisitActions museum={museum} locale={locale} />
      <ClosureNote
        closedOn={museum.closed_on}
        tempClosed={museum.temp_closed}
        tempClosedUntil={museum.temp_closed_until}
        locale={locale}
      />
      {description === null ? null : <p>{description}</p>}
      <section aria-labelledby="museum-practical">
        <h2 id="museum-practical">{m.museum_practical()}</h2>
        <dl className="facts">
          <Fact label={m.fact_address()}>
            {address.length === 0 ? (
              <Unknown />
            ) : (
              address.map((line) => (
                <span key={line} className="fact-line">
                  {line}
                </span>
              ))
            )}
          </Fact>
          {museum.admission_adult_cents === null ? null : (
            <Fact label={m.fact_admission()}>
              {formatMoney(museum.admission_adult_cents, locale)}
              {museum.price_verified_at === null
                ? null
                : ` · ${m.fact_admission_checked({ date: formatDay(museum.price_verified_at, locale) })}`}
            </Fact>
          )}
          <Fact label={m.fact_categories()}>
            {museum.categories.length === 0 ? (
              <Unknown />
            ) : (
              museum.categories.map((c) => CATEGORY_LABEL[c]()).join(', ')
            )}
          </Fact>
          <Fact label={m.fact_website()}>
            {museum.website === null ? <Unknown /> : <External href={museum.website} />}
          </Fact>
        </dl>
        {museum.lat === null || museum.lon === null ? null : (
          <p>
            <Link href={pathOf({ page: 'map', locale, query: '', museum: museum.slug })}>
              <IconMapPin /> {m.museum_on_map()}
            </Link>
          </p>
        )}
      </section>
      <section className="stack" aria-labelledby="museum-score">
        <h2 id="museum-score">{m.score_h()}</h2>
        <ScoreSummary museum={museum} locale={locale} readSlug={museum.slug} />
      </section>
      <MyReviewSlot museum={museum} locale={locale} />
      {latest === undefined || latest.items.length === 0 ? null : (
        <section className="stack" aria-labelledby="museum-reviews">
          <h2 id="museum-reviews">{m.review_list_h()}</h2>
          <ul className="review-list plain-list stack">
            {latest.items.map((review) => (
              <li key={review.id}>
                <ReviewCard review={review} locale={locale} />
              </li>
            ))}
          </ul>
          {latest.next_cursor === null ? null : (
            // The count is folded with the scores (A§11).
            <RatingFold museumId={museum.id}>
              <p>
                <Link href={pathOf({ page: 'museum-reviews', locale, slug: museum.slug })}>
                  {m.review_read_all({ count: String(museum.rating_count) })}
                </Link>
              </p>
            </RatingFold>
          )}
        </section>
      )}
      <section aria-labelledby="museum-facts">
        <h2 id="museum-facts">{m.museum_facts()}</h2>
        <dl className="facts">
          <Fact label={m.fact_municipality()}>
            {museum.municipality_name === null ? <Unknown /> : museum.municipality_name}
          </Fact>
          <Fact label={m.fact_province()}>
            {provinceSlug === undefined ? (
              <Unknown />
            ) : (
              <Link href={pathOf({ page: 'province', locale, province: provinceSlug, query: '' })}>
                {PROVINCE_NAME[provinceSlug]()}
              </Link>
            )}
          </Fact>
          <Fact label={m.fact_museumnl()}>
            {museum.museumnl_url === null ? <Unknown /> : <External href={museum.museumnl_url} />}
          </Fact>
        </dl>
      </section>
      <ReportChange slug={museum.slug} locale={locale} />
    </article>
  );
}
