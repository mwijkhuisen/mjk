// Generated: do not edit.
// Command: node scripts/build-province-outlines.ts --in <geojson> --source https://api.pdok.nl/cbs/gebiedsindelingen/ogc/v1/collections/provincie_gegeneraliseerd/items?f=json&limit=1000 --retrieved 2026-12-01T11:48:35Z
// Source: https://api.pdok.nl/cbs/gebiedsindelingen/ogc/v1/collections/provincie_gegeneraliseerd/items?f=json&limit=1000 (retrieved 2026-12-01T11:48:35Z, sha256 877263dcb3aea369b31a7f3e8c76ed17f2a53b5c34051ced6de87439026aae70), year 2026.
// Licence: CC BY 4.0, CBS / PDOK. Tolerance 4.5 units, rings under 2 km² dropped.
// Projection: projectNl in packages/contracts/src/geo.ts, one unit = 0.001 degrees of latitude.
import type { ProvinceCode } from '@mjk/contracts';

/** Per province a square box [x, y, side] in projected units, centred on its bounding box with a margin. */
export const PROVINCE_BOXES: Readonly<Record<ProvinceCode, readonly [x: number, y: number, side: number]>> = {
  'NL-DR': [1745, 449, 686],
  'NL-FL': [1103, 812, 680],
  'NL-FR': [935, -17, 1116],
  'NL-GE': [1016, 927, 1293],
  'NL-GR': [1734, 92, 824],
  'NL-LI': [1062, 1845, 1182],
  'NL-NB': [523, 1519, 1309],
  'NL-NH': [461, 441, 1170],
  'NL-OV': [1532, 764, 900],
  'NL-UT': [938, 1326, 589],
  'NL-ZE': [55, 1897, 648],
  'NL-ZH': [339, 1290, 838],
};
