import { NL_BOX } from './common.ts';

// The one projection of the province "place graphic" (P3f): scripts/build-province-outlines.ts draws the
// outlines with it and the card component places the museum's dot with it, so the two cannot disagree.
// Equirectangular, true at 52.2 N (the middle of the country). One unit is 0.001 degrees of latitude
// (about 111 m); x grows east, y grows south (SVG).

export const NL_PROJECTION = {
  lon0: NL_BOX.lonMin,
  lat0: NL_BOX.latMax,
  k: 1000,
  cos: Math.cos((52.2 * Math.PI) / 180),
} as const;

/** Unrounded projected units. */
export function projectNl(lat: number, lon: number): [x: number, y: number] {
  const { lon0, lat0, k, cos } = NL_PROJECTION;
  return [(lon - lon0) * cos * k, (lat0 - lat) * k];
}

/** Fractions of a province box's side: the card draws a ring, then a dot, at the museum. */
export const DOT_RADIUS = 0.046;
export const RING_RADIUS = 0.071;
