// Generates the province outlines of the "place graphic" on museum cards (P3f) from the CBS
// "Gebiedsindelingen" provinces (PDOK, generalised, CC BY 4.0):
//   apps/web/src/lib/provinces/outlines.ts   the path data, one string per province
//   apps/web/src/lib/provinces/boxes.ts      a square box per province (the card imports only this)
//
//   node scripts/build-province-outlines.ts --in <geojson> --source <url> --retrieved <iso time>
//     [--year <n>] [--tolerance <units>] [--min-area <km²>]
//
// Offline: it reads its --in file and nothing else (no network API is imported; the source URL arrives as an
// argument and is only written into the header of the generated file). Vertices are projected with
// packages/contracts/src/geo.ts, the projection the card component places its dot with, then simplified
// (Douglas-Peucker, one tolerance) and rounded to integers. One unit is 0.001 degrees of latitude (~111 m).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { NL_BOX, PROVINCE_CODES, type ProvinceCode } from '../packages/contracts/src/common.ts';
import { projectNl } from '../packages/contracts/src/geo.ts';

export const OUT_DIR = join(import.meta.dirname, '..', 'apps/web/src/lib/provinces');
/** CBS province codes (PV20 to PV31) to ours. */
export const STATCODES: Readonly<Record<string, ProvinceCode>> = {
  PV20: 'NL-GR',
  PV21: 'NL-FR',
  PV22: 'NL-DR',
  PV23: 'NL-OV',
  PV24: 'NL-FL',
  PV25: 'NL-GE',
  PV26: 'NL-UT',
  PV27: 'NL-NH',
  PV28: 'NL-ZH',
  PV29: 'NL-ZE',
  PV30: 'NL-NB',
  PV31: 'NL-LI',
};
export const DEFAULT_TOLERANCE = 4.5;
export const DEFAULT_MIN_AREA = 2;
export const LICENCE = 'CC BY 4.0, CBS / PDOK';
/** Rounding every coordinate moves it by at most sqrt(0.5² + 0.5²) units. */
const ROUNDING_ERROR = 0.71;
/** Kilometres in one projected unit (0.001 degrees of latitude). */
const KM_PER_UNIT = (6371.0088 * Math.PI) / 180 / 1000;
const BOX_MARGIN = 1.15;
const MAX_POINTS = 400;

type Pt = readonly [number, number];
export type Ring = Pt[];
export interface BuildOptions {
  year?: number | undefined;
  tolerance: number;
  minArea: number;
  /** Header text only. */
  source: string;
  retrieved: string;
  sha256: string;
  command: string;
}
export interface BuildStats {
  year: number;
  perProvince: Record<string, { points: number; rings: number }>;
  dropped: { province: string; kind: 'outer' | 'hole' | 'degenerate'; areaKm2: number }[];
  maxError: number;
}

class InputError extends Error {}
const fail = (message: string): never => {
  throw new InputError(message);
};
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function readRing(raw: unknown, where: string): Ring {
  if (!Array.isArray(raw) || raw.length < 4) return fail(`${where}: a ring needs at least 4 positions`);
  const ring: Ring = raw.map((p) => {
    if (!Array.isArray(p) || typeof p[0] !== 'number' || typeof p[1] !== 'number')
      return fail(`${where}: bad position`);
    const [lon, lat] = p as [number, number];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return fail(`${where}: a coordinate is not finite`);
    if (lon < NL_BOX.lonMin || lon > NL_BOX.lonMax || lat < NL_BOX.latMin || lat > NL_BOX.latMax)
      return fail(`${where}: a coordinate lies outside the Netherlands box`);
    return projectNl(lat, lon);
  });
  const [a, b] = [ring[0] as Pt, ring[ring.length - 1] as Pt];
  if (a[0] !== b[0] || a[1] !== b[1]) fail(`${where}: a ring is not closed`);
  return ring.slice(0, -1);
}

/** The year's provinces as polygons (each: outer ring first, then holes), in projected units. */
function readProvinces(geojson: unknown, wantedYear: number | undefined) {
  if (!isRecord(geojson) || geojson.type !== 'FeatureCollection' || !Array.isArray(geojson.features))
    return fail('not a GeoJSON FeatureCollection');
  const features = geojson.features.map((f, i) => {
    if (!isRecord(f) || !isRecord(f.properties) || !isRecord(f.geometry)) return fail(`feature ${i}: malformed`);
    const { jaarcode, statcode } = f.properties;
    if (typeof jaarcode !== 'number' || typeof statcode !== 'string')
      return fail(`feature ${i}: no jaarcode or statcode`);
    return { jaarcode, statcode, geometry: f.geometry, i };
  });
  const year = wantedYear ?? Math.max(...features.map((f) => f.jaarcode));
  const found = new Map<ProvinceCode, Ring[][]>();
  for (const f of features.filter((x) => x.jaarcode === year)) {
    const code = STATCODES[f.statcode];
    if (!code) return fail(`unknown province code ${f.statcode}`);
    if (found.has(code)) return fail(`${f.statcode} appears twice in ${year}`);
    const where = `${f.statcode}`;
    const { type, coordinates } = f.geometry;
    const polygons =
      type === 'Polygon' ? [coordinates] : type === 'MultiPolygon' ? coordinates : fail(`${where}: not a polygon`);
    if (!Array.isArray(polygons) || polygons.length === 0) return fail(`${where}: no polygons`);
    found.set(
      code,
      polygons.map((poly) => {
        if (!Array.isArray(poly) || poly.length === 0) return fail(`${where}: empty polygon`);
        return poly.map((ring, r) => readRing(ring, `${where} ring ${r}`));
      }),
    );
  }
  for (const [statcode, code] of Object.entries(STATCODES))
    if (!found.has(code)) fail(`${statcode} (${code}) is missing in ${year}`);
  return { year, found };
}

const area = (ring: Ring): number => {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i] as Pt;
    const [x2, y2] = ring[(i + 1) % ring.length] as Pt;
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
};

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Douglas-Peucker on the open chain pts[from..to], both ends kept. */
function chain(pts: Pt[], from: number, to: number, tolerance: number, keep: boolean[]): void {
  const stack: [number, number][] = [[from, to]];
  while (stack.length > 0) {
    const [i, j] = stack.pop() as [number, number];
    let far = -1;
    let max = tolerance;
    for (let k = i + 1; k < j; k++) {
      const d = distToSegment(pts[k] as Pt, pts[i] as Pt, pts[j] as Pt);
      if (d > max) {
        max = d;
        far = k;
      }
    }
    if (far >= 0) {
      keep[far] = true;
      stack.push([i, far], [far, j]);
    }
  }
}

/** A closed ring: split at the vertex farthest from the first, simplify both halves. */
function simplify(ring: Ring, tolerance: number): Ring {
  const first = ring[0] as Pt;
  let far = 0;
  let max = -1;
  ring.forEach((p, i) => {
    const d = Math.hypot(p[0] - first[0], p[1] - first[1]);
    if (d > max) {
      max = d;
      far = i;
    }
  });
  const pts = [...ring, first];
  const keep = pts.map(() => false);
  keep[0] = keep[far] = keep[pts.length - 1] = true;
  chain(pts, 0, far, tolerance, keep);
  chain(pts, far, pts.length - 1, tolerance, keep);
  return pts.slice(0, -1).filter((_, i) => keep[i]);
}

/** `M x y`, then relative `l` pairs, then `z`; no separator where a minus sign already separates. */
function subpath(ring: Ring): string {
  const [x0, y0] = ring[0] as Pt;
  let out = `M${x0} ${y0}l`;
  let prev = '';
  for (let i = 1; i < ring.length; i++) {
    const [px, py] = ring[i - 1] as Pt;
    const [x, y] = ring[i] as Pt;
    for (const n of [x - px, y - py]) {
      const t = String(n);
      out += prev !== '' && !t.startsWith('-') ? ` ${t}` : t;
      prev = t;
    }
  }
  return `${out}z`;
}

const roundedRing = (ring: Ring): Ring => {
  const r = ring.map((p): Pt => [Math.round(p[0]), Math.round(p[1])]);
  return r.filter((p, i) => i === 0 || p[0] !== (r[i - 1] as Pt)[0] || p[1] !== (r[i - 1] as Pt)[1]);
};

export function buildOutlines(
  geojson: unknown,
  opts: BuildOptions,
): { outlines: string; boxes: string; stats: BuildStats } {
  const { year, found } = readProvinces(geojson, opts.year);
  const minUnits2 = opts.minArea / (KM_PER_UNIT * KM_PER_UNIT);
  const stats: BuildStats = {
    year,
    perProvince: {},
    dropped: [],
    maxError: +(opts.tolerance + ROUNDING_ERROR).toFixed(2),
  };
  const paths: string[] = [];
  const boxes: string[] = [];
  for (const code of PROVINCE_CODES) {
    const subpaths: string[] = [];
    let points = 0;
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const polygon of found.get(code) as Ring[][]) {
      const outerKm2 = area(polygon[0] as Ring) * KM_PER_UNIT * KM_PER_UNIT;
      if (area(polygon[0] as Ring) < minUnits2) {
        stats.dropped.push({ province: code, kind: 'outer', areaKm2: +outerKm2.toFixed(2) });
        continue;
      }
      for (const [r, ring] of polygon.entries()) {
        const km2 = area(ring) * KM_PER_UNIT * KM_PER_UNIT;
        if (r > 0 && area(ring) < minUnits2) {
          stats.dropped.push({ province: code, kind: 'hole', areaKm2: +km2.toFixed(2) });
          continue;
        }
        const simple = roundedRing(simplify(ring, opts.tolerance));
        if (
          simple.length > 1 &&
          (simple[0] as Pt)[0] === (simple.at(-1) as Pt)[0] &&
          (simple[0] as Pt)[1] === (simple.at(-1) as Pt)[1]
        )
          simple.pop();
        if (simple.length < 3) {
          stats.dropped.push({ province: code, kind: 'degenerate', areaKm2: +km2.toFixed(2) });
          continue;
        }
        points += simple.length;
        if (r === 0)
          for (const [x, y] of simple)
            [minX, minY, maxX, maxY] = [Math.min(minX, x), Math.min(minY, y), Math.max(maxX, x), Math.max(maxY, y)];
        subpaths.push(subpath(simple));
      }
    }
    if (subpaths.length === 0 || points > MAX_POINTS)
      fail(`${code}: ${points} points (limit ${MAX_POINTS}); raise --tolerance`);
    stats.perProvince[code] = { points, rings: subpaths.length };
    const side = Math.ceil(Math.max(maxX - minX, maxY - minY) * BOX_MARGIN);
    // Biome puts a value that does not fit in 120 columns on its own line.
    const one = `  '${code}': '${subpaths.join('')}',`;
    paths.push(one.length <= 120 ? one : `  '${code}':\n    '${subpaths.join('')}',`);
    boxes.push(
      `  '${code}': [${Math.round((minX + maxX) / 2 - side / 2)}, ${Math.round((minY + maxY) / 2 - side / 2)}, ${side}],`,
    );
  }
  const header = [
    '// Generated: do not edit.',
    `// Command: ${opts.command}`,
    `// Source: ${opts.source} (retrieved ${opts.retrieved}, sha256 ${opts.sha256}), year ${year}.`,
    `// Licence: ${LICENCE}. Tolerance ${opts.tolerance} units, rings under ${opts.minArea} km² dropped.`,
    '// Projection: projectNl in packages/contracts/src/geo.ts, one unit = 0.001 degrees of latitude.',
  ].join('\n');
  const outlines = `${header}
import type { ProvinceCode } from '@mjk/contracts';

// SVG path data, even-odd fill: each ring is a closed subpath (outer rings and holes).
export const PROVINCE_PATHS: Readonly<Record<ProvinceCode, string>> = {
${paths.join('\n')}
};

/** Units: the tolerance plus the rounding. A point this close to an outline's edge may fall on either side. */
export const MAX_ERROR = ${stats.maxError};
`;
  const boxesText = `${header}
import type { ProvinceCode } from '@mjk/contracts';

/** Per province a square box [x, y, side] in projected units, centred on its bounding box with a margin. */
export const PROVINCE_BOXES: Readonly<Record<ProvinceCode, readonly [x: number, y: number, side: number]>> = {
${boxes.join('\n')}
};
`;
  return { outlines, boxes: boxesText, stats };
}

/** `--source` and `--retrieved` are written into `//` comments: no control character, no line break, at most 300 characters. */
export function commentSafe(s: string): boolean {
  if (s.length > 300) return false;
  for (const c of s) {
    const n = c.codePointAt(0) ?? 0;
    if (n < 0x20 || n === 0x7f || n === 0x2028 || n === 0x2029) return false;
  }
  return true;
}

export function main(argv: string[]): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      in: { type: 'string' },
      source: { type: 'string' },
      retrieved: { type: 'string' },
      year: { type: 'string' },
      tolerance: { type: 'string' },
      'min-area': { type: 'string' },
    },
    strict: true,
  });
  const num = (s: string | undefined, d: number) => (s === undefined ? d : Number(s));
  const tolerance = num(values.tolerance, DEFAULT_TOLERANCE);
  const minArea = num(values['min-area'], DEFAULT_MIN_AREA);
  const year = values.year === undefined ? undefined : Number(values.year);
  if (
    !values.in ||
    !values.source ||
    !values.retrieved ||
    !commentSafe(values.source) ||
    !commentSafe(values.retrieved) ||
    !(tolerance > 0) ||
    !(minArea >= 0) ||
    Number.isNaN(year)
  ) {
    console.error(
      'usage: node scripts/build-province-outlines.ts --in <geojson> --source <url> --retrieved <iso time> [--year <n>] [--tolerance <units>] [--min-area <km²>]',
    );
    return 64;
  }
  try {
    const raw = readFileSync(values.in);
    const command = `node scripts/build-province-outlines.ts --in <geojson> --source ${values.source} --retrieved ${values.retrieved}${values.year ? ` --year ${values.year}` : ''}${values.tolerance ? ` --tolerance ${tolerance}` : ''}${values['min-area'] ? ` --min-area ${minArea}` : ''}`;
    const { outlines, boxes, stats } = buildOutlines(JSON.parse(raw.toString('utf8')), {
      year,
      tolerance,
      minArea,
      source: values.source,
      retrieved: values.retrieved,
      sha256: createHash('sha256').update(raw).digest('hex'),
      command,
    });
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(join(OUT_DIR, 'outlines.ts'), outlines);
    writeFileSync(join(OUT_DIR, 'boxes.ts'), boxes);
    console.log(`year ${stats.year}, tolerance ${tolerance}, min area ${minArea} km², MAX_ERROR ${stats.maxError}`);
    for (const [code, s] of Object.entries(stats.perProvince))
      console.log(`${code}: ${s.points} points, ${s.rings} rings`);
    for (const code of PROVINCE_CODES) {
      const d = stats.dropped.filter((x) => x.province === code);
      if (d.length > 0)
        console.log(
          `${code} dropped: ${d.length} rings (${d.filter((x) => x.kind === 'hole').length} holes), largest ${Math.max(...d.map((x) => x.areaKm2))} km²`,
        );
    }
    return 0;
  } catch (e) {
    console.error(`build-province-outlines: ${e instanceof InputError ? e.message : 'cannot read or parse the input'}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
