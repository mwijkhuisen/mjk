import {
  DOT_RADIUS,
  type MuseumListItem,
  PROVINCE_CODES,
  type ProvinceCode,
  projectNl,
  RING_RADIUS,
} from '@mjk/contracts';
import { PROVINCE_BOXES } from '../../lib/provinces/boxes.ts';
import { PROVINCE_PATHS } from '../../lib/provinces/outlines.ts';
import { CategoryTile } from './CategoryTile.tsx';

/** The one place that names the id of a province outline in the page's hidden defs. */
export const provinceRef = (code: ProvinceCode) => `mjk-province-${code}`;

/** The hidden defs: render once per list. No fill or stroke here: the classes on each <use> style the shape. */
export function ProvinceOutlines() {
  return (
    <svg className="province-defs" aria-hidden="true" focusable="false" width="0" height="0">
      <defs>
        {PROVINCE_CODES.map((code) => (
          <path key={code} id={provinceRef(code)} d={PROVINCE_PATHS[code]} vectorEffect="non-scaling-stroke" />
        ))}
      </defs>
    </svg>
  );
}

type Place = { province: ProvinceCode; x: number; y: number };

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Null when the museum has no province or point, or the dot and its ring would leave the province's box. */
export function placeOf(m: Pick<MuseumListItem, 'province_code' | 'lat' | 'lon'>): Place | null {
  if (m.province_code == null || m.lat == null || m.lon == null) return null;
  const [bx, by, side] = PROVINCE_BOXES[m.province_code];
  const [px, py] = projectNl(m.lat, m.lon);
  const x = Math.round(px);
  const y = Math.round(py);
  const r = RING_RADIUS * side;
  if (x - r < bx || x + r > bx + side || y - r < by || y + r > by + side) return null;
  return { province: m.province_code, x, y };
}

export function PlaceGraphic({ province, x, y }: Place) {
  const [bx, by, side] = PROVINCE_BOXES[province];
  return (
    <svg
      viewBox={`${bx} ${by} ${side} ${side}`}
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
      className="thumb place"
    >
      {PROVINCE_CODES.filter((c) => c !== province).map((c) => (
        <use key={c} href={`#${provinceRef(c)}`} className="place__other" />
      ))}
      <use href={`#${provinceRef(province)}`} className="place__own" />
      <circle className="place__ring" cx={x} cy={y} r={round1(RING_RADIUS * side)} />
      <circle className="place__dot" cx={x} cy={y} r={round1(DOT_RADIUS * side)} />
    </svg>
  );
}

/** The one fallback rule of a card without a photo: the place, else the first category's tile. */
export function MuseumThumb({
  museum,
}: {
  museum: Pick<MuseumListItem, 'categories' | 'province_code' | 'lat' | 'lon'>;
}) {
  const place = placeOf(museum);
  return place ? <PlaceGraphic {...place} /> : <CategoryTile category={museum.categories[0] ?? 'other'} />;
}
