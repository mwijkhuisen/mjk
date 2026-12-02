import type { PublicSavingsYear, SavingsYear, VisitMuseum } from '@mjk/contracts';
import { formatCount, formatMoney } from '../../lib/format.ts';
import { museumName } from '../../lib/names.ts';
import { Link } from '../../lib/router.tsx';
import { type Locale, pathOf } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';

/** A museum of the member's own lists: a link while it is public, else the name alone. */
export function MuseumRef({ museum, locale }: { museum: VisitMuseum; locale: Locale }) {
  const name = museumName(museum, locale);
  return museum.slug === null ? (
    <span>{name}</span>
  ) : (
    <Link href={pathOf({ page: 'museum', locale, slug: museum.slug })}>{name}</Link>
  );
}

// € saved per calendar year (A§10, Q8, Q9): the adult price counts for everyone, so the figure is
// an estimate. A museum without a usable price is named, a stale one marked.

const MINUS = String.fromCharCode(0x2212);

/** Money with a typographic minus; Intl never sees a negative number (engines differ on the sign). */
export function signedMoney(cents: number, locale: Locale): string {
  return cents < 0 ? `${MINUS} ${formatMoney(-cents, locale)}` : formatMoney(cents, locale);
}

export function Savings({
  savings,
  locale,
  shared,
  shareHref,
}: {
  savings: readonly SavingsYear[];
  locale: Locale;
  shared: boolean;
  shareHref: string;
}) {
  return (
    <section className="stack" aria-labelledby="passport-savings">
      <h2 id="passport-savings">{m.savings_h()}</h2>
      {savings.length === 0 ? <p>{m.passport_savings_none()}</p> : null}
      {[...savings]
        .sort((a, b) => b.year - a.year)
        .map((y) => {
          const net = y.reason === 'no_card_price' ? null : y.net_cents;
          return (
            <div key={`${y.year}-${y.card_type}`} className="card stack savings-card">
              <h3>{m.savings_year_title({ year: String(y.year) })}</h3>
              {net === null ? (
                <p>{m.passport_no_card_price()}</p>
              ) : (
                <p>
                  <span className="savings-card__figure">{signedMoney(net, locale)}</span>{' '}
                  <span className="muted">{m.savings_net_caption()}</span>
                </p>
              )}
              {net !== null && net < 0 ? <p>{m.savings_to_go({ amount: formatMoney(-net, locale) })}</p> : null}
              <dl className="savings-card__rows">
                <div>
                  <dt>{m.savings_admission({ n: formatCount(y.counted, locale) })}</dt>
                  <dd>{formatMoney(y.saved_cents, locale)}</dd>
                </div>
                {net === null || y.card_price_cents === null ? null : (
                  <>
                    <div>
                      <dt>{m.savings_card_price()}</dt>
                      <dd>{signedMoney(-y.card_price_cents, locale)}</dd>
                    </div>
                    <div>
                      <dt>{m.savings_net_total()}</dt>
                      <dd>{signedMoney(net, locale)}</dd>
                    </div>
                  </>
                )}
              </dl>
              {y.unpriced.length === 0 ? null : (
                <div className="muted">
                  <p>{m.passport_unpriced()}</p>
                  <ul>
                    {y.unpriced.map((u) => (
                      <li key={u.museum.id}>
                        <MuseumRef museum={u.museum} locale={locale} />
                        {u.stale ? <span> ({m.passport_price_stale()})</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          );
        })}
      <p className="muted">{shared ? m.savings_note_shared() : m.savings_note_private()}</p>
      {shared ? null : <Link href={shareHref}>{m.savings_share_link()}</Link>}
    </section>
  );
}

/** The public profile's savings: the net per year, only years above zero (the API sends no others). */
export function PublicSavings({
  savings,
  locale,
}: {
  savings: readonly PublicSavingsYear[] | undefined;
  locale: Locale;
}) {
  if (savings === undefined || savings.length === 0) return null;
  return (
    <section className="stack" aria-labelledby="profile-savings">
      <h2 id="profile-savings">{m.profile_savings_h()}</h2>
      <ul className="plain-list public-savings">
        {[...savings]
          .sort((a, b) => b.year - a.year)
          .map((y) => (
            <li key={y.year}>
              {m.profile_savings_year({ year: String(y.year), amount: formatMoney(y.net_cents, locale) })}
            </li>
          ))}
      </ul>
      <p className="muted">{m.profile_savings_note()}</p>
    </section>
  );
}
