import type { MuseumListItem } from '@mjk/contracts';
import { museumName } from '../../lib/names.ts';
import { Link } from '../../lib/router.tsx';
import { type Locale, pathOf } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { CardScore } from '../reviews/CardScore.tsx';
import { IconMapPin } from '../ui/icons.tsx';
import { ClosureNote } from './ClosureNote.tsx';
import { MuseumkaartStatus } from './MuseumkaartStatus.tsx';
import { MarkSlot } from './MuseumMarks.tsx';
import { MuseumThumb } from './PlaceGraphic.tsx';
import { PROVINCE_NAME, provinceSlugOf } from './provinces.ts';

function placeLine(museum: Pick<MuseumListItem, 'place' | 'province_code'>): string {
  if (museum.place === null) return m.card_place_unknown();
  const slug = museum.province_code === null ? undefined : provinceSlugOf(museum.province_code);
  return slug === undefined ? museum.place : m.card_place({ place: museum.place, province: PROVINCE_NAME[slug]() });
}

/** One row: the thumbnail, the text column, and (members only) the wishlist toggle at the right edge. */
export function MuseumCard({
  museum,
  locale,
  heading = 2,
}: {
  museum: MuseumListItem;
  locale: Locale;
  heading?: 2 | 3;
}) {
  const Heading = heading === 3 ? 'h3' : 'h2';
  const name = museumName(museum, locale);
  return (
    <article className="card museum-card">
      <MuseumThumb museum={museum} />
      <div className="museum-card__body">
        <Heading className="museum-card__name">
          <Link href={pathOf({ page: 'museum', locale, slug: museum.slug })}>{name}</Link>
        </Heading>
        <p className="museum-card__place">
          <IconMapPin /> <span>{placeLine(museum)}</span>
        </p>
        <div>
          <MuseumkaartStatus status={museum.museumkaart_status} locale={locale} />
        </div>
        <CardScore museum={museum} locale={locale} />
        <ClosureNote closedOn={museum.closed_on} tempClosed={museum.temp_closed} locale={locale} />
        <MarkSlot museumId={museum.id} name={name} compact />
      </div>
    </article>
  );
}
