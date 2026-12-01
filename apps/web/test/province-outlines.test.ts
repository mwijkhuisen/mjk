import { readFileSync } from 'node:fs';
import { PROVINCE_CODES, type ProvinceCode, projectNl, RING_RADIUS } from '@mjk/contracts';
import { describe, expect, it } from 'vitest';
import { PROVINCE_BOXES } from '../src/lib/provinces/boxes.ts';
import { MAX_ERROR, PROVINCE_PATHS } from '../src/lib/provinces/outlines.ts';

type Pt = [number, number];

/** The subset the generator writes: `M x y`, then relative `l` pairs, then `z`, per ring. */
function parse(path: string): Pt[][] {
  return path
    .split('z')
    .filter(Boolean)
    .map((sub) => {
      const m = /^M(-?\d+) (-?\d+)l([-\d ]+)$/.exec(sub);
      if (!m) throw new Error(`cannot parse ${sub.slice(0, 40)}`);
      const d = (m[3] as string).match(/-?\d+/g)?.map(Number) as number[];
      expect(d.length % 2).toBe(0);
      let [x, y] = [Number(m[1]), Number(m[2])];
      const ring: Pt[] = [[x, y]];
      for (let i = 0; i < d.length; i += 2) {
        x += d[i] as number;
        y += d[i + 1] as number;
        ring.push([x, y]);
      }
      return ring;
    });
}

const rings = (code: ProvinceCode) => parse(PROVINCE_PATHS[code]);

/** Even-odd over every ring of the province. */
function inside(code: ProvinceCode, [px, py]: Pt): boolean {
  let hit = false;
  for (const ring of rings(code))
    for (let i = 0; i < ring.length; i++) {
      const [x1, y1] = ring[i] as Pt;
      const [x2, y2] = ring[(i + 1) % ring.length] as Pt;
      if (y1 > py !== y2 > py && px < x1 + ((py - y1) * (x2 - x1)) / (y2 - y1)) hit = !hit;
    }
  return hit;
}

function edgeDistance(code: ProvinceCode, [px, py]: Pt): number {
  let best = Infinity;
  for (const ring of rings(code))
    for (let i = 0; i < ring.length; i++) {
      const [x1, y1] = ring[i] as Pt;
      const [x2, y2] = ring[(i + 1) % ring.length] as Pt;
      const len2 = (x2 - x1) ** 2 + (y2 - y1) ** 2;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / len2));
      best = Math.min(best, Math.hypot(px - (x1 + t * (x2 - x1)), py - (y1 + t * (y2 - y1))));
    }
  return best;
}

const read = (rel: string) =>
  JSON.parse(readFileSync(new URL(`../../server/test/fixtures/${rel}`, import.meta.url), 'utf8'));
const municipalities = new Map<string, ProvinceCode>(
  (read('catalogue/municipalities.json') as { name: string; province: ProvinceCode }[]).map((m) => [
    m.name,
    m.province,
  ]),
);
interface Museum {
  name: string;
  province: ProvinceCode;
  lat: number;
  lon: number;
}
const museums: Museum[] = [
  ...(
    read('museums/rce/normal.golden.json').rows as {
      name: string;
      municipalityName: string;
      lat: number;
      lon: number;
    }[]
  )
    .filter((r) => municipalities.has(r.municipalityName))
    .map((r) => ({
      name: r.name,
      province: municipalities.get(r.municipalityName) as ProvinceCode,
      lat: r.lat,
      lon: r.lon,
    })),
  ...(
    read('museums/wikidata/normal.golden.json').rows as {
      name: string;
      provinceCode: ProvinceCode | null;
      lat: number | null;
      lon: number | null;
    }[]
  )
    .filter((r) => r.provinceCode && r.lat != null && r.lon != null)
    .map((r) => ({
      name: r.name,
      province: r.provinceCode as ProvinceCode,
      lat: r.lat as number,
      lon: r.lon as number,
    })),
];

// Museums that really lie outside their province's generalised outline, and why.
const EXCEPTIONS: Record<string, string> = {
  'Museum Schokland':
    'RCE lists the municipality Kampen (Overijssel), so the test expects NL-OV; Schokland lies in Noordoostpolder, Flevoland, and the point is inside the NL-FL outline',
};

describe('province outlines', () => {
  it('has exactly the 12 provinces, each parsed, closed and small', () => {
    expect(Object.keys(PROVINCE_PATHS).sort()).toEqual([...PROVINCE_CODES]);
    expect(Object.keys(PROVINCE_BOXES).sort()).toEqual([...PROVINCE_CODES]);
    for (const code of PROVINCE_CODES) {
      expect(PROVINCE_PATHS[code].endsWith('z'), code).toBe(true);
      const all = rings(code);
      expect(all.length).toBeGreaterThan(0);
      expect(
        all.reduce((n, r) => n + r.length, 0),
        code,
      ).toBeLessThanOrEqual(400);
      for (const r of all) expect(r.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('has square integer boxes', () => {
    for (const [x, y, side] of Object.values(PROVINCE_BOXES)) {
      expect([x, y, side].every(Number.isInteger)).toBe(true);
      expect(side).toBeGreaterThan(0);
    }
  });

  it('reads enough recorded museums', () => {
    expect(museums.length).toBeGreaterThan(250);
  });

  it('puts every recorded museum inside its own province, or within MAX_ERROR of its edge', () => {
    const failing = museums
      .filter((m) => {
        const p = projectNl(m.lat, m.lon);
        return !inside(m.province, p) && edgeDistance(m.province, p) > MAX_ERROR;
      })
      .map((m) => m.name)
      .filter((name) => !(name in EXCEPTIONS));
    expect(failing).toEqual([]);
  });

  it('keeps every museum and its ring inside its province box', () => {
    const failing = museums.filter((m) => {
      const [bx, by, side] = PROVINCE_BOXES[m.province];
      const [x, y] = projectNl(m.lat, m.lon);
      const r = RING_RADIUS * side;
      return x - r < bx || x + r > bx + side || y - r < by || y + r > by + side;
    });
    expect(failing.map((m) => m.name).filter((name) => !(name in EXCEPTIONS))).toEqual([]);
  });
});
