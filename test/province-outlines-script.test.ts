import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PROVINCE_CODES } from '../packages/contracts/src/common.ts';
import {
  buildOutlines,
  commentSafe,
  DEFAULT_MIN_AREA,
  DEFAULT_TOLERANCE,
  main,
} from '../scripts/build-province-outlines.ts';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/provinces/tiny.geojson', import.meta.url), 'utf8'));
const opts = {
  tolerance: DEFAULT_TOLERANCE,
  minArea: DEFAULT_MIN_AREA,
  source: 'test',
  retrieved: 'test',
  sha256: 'test',
  command: 'test',
};

/** The generated modules are TypeScript; evaluate only their data lines. */
const record = (text: string) =>
  Object.fromEntries([...text.matchAll(/'(NL-[A-Z]{2})':\s*(\[[^\]]*\]|'[^']*')/g)].map((m) => [m[1], m[2]])) as Record<
    string,
    string
  >;
const withFeatures = (f: (features: Record<string, unknown>[]) => unknown[]) => ({
  type: 'FeatureCollection',
  features: f(fixture.features),
});

describe('buildOutlines', () => {
  const { outlines, boxes, stats } = buildOutlines(fixture, opts);
  const paths = record(outlines);

  it('makes one closed path per province, drops the small ring and keeps the hole', () => {
    expect(Object.keys(paths).sort()).toEqual([...PROVINCE_CODES]);
    for (const p of Object.values(paths)) {
      const subpaths = p.slice(1, -1).split('z').filter(Boolean);
      expect(p.endsWith("z'")).toBe(true);
      for (const s of subpaths) expect(s).toMatch(/^M-?\d+ -?\d+l[-\d ]+$/);
    }
    expect(stats.dropped).toEqual([{ province: 'NL-FR', kind: 'outer', areaKm2: expect.any(Number) }]);
    expect(paths['NL-FR']?.split('z').length).toBe(2);
    expect(paths['NL-GR']?.split('z').length).toBe(3); // outer ring and hole (PV20)
    expect(paths['NL-DR']?.split('z').length).toBe(3); // two big squares (PV22)
    expect(stats.maxError).toBe(DEFAULT_TOLERANCE + 0.71);
  });

  it('makes square integer boxes', () => {
    const b = record(boxes);
    expect(Object.keys(b).sort()).toEqual([...PROVINCE_CODES]);
    for (const v of Object.values(b)) {
      const [x, y, side] = JSON.parse(v) as number[];
      expect([x, y, side].every(Number.isInteger)).toBe(true);
      expect(side).toBeGreaterThan(0);
    }
  });

  it('takes the newest year unless asked, and needs every province in it', () => {
    expect(stats.year).toBe(2026);
    expect(() => buildOutlines(fixture, { ...opts, year: 2025 })).toThrow(/missing/);
  });
});

describe('buildOutlines input', () => {
  it.each([
    ['not a FeatureCollection', { type: 'Feature' }],
    [
      'a missing province',
      withFeatures((f) => f.filter((x) => (x.properties as { statcode: string }).statcode !== 'PV31')),
    ],
    ['a duplicate province', withFeatures((f) => [...f, f[0]])],
    ['an unknown code', withFeatures((f) => [...f, { ...f[0], properties: { jaarcode: 2026, statcode: 'PV99' } }])],
    [
      'a coordinate outside the NL box',
      withFeatures((f) => [
        {
          ...f[0],
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [10, 52],
                [10.1, 52],
                [10.1, 52.1],
                [10, 52],
              ],
            ],
          },
        },
        ...f.slice(1),
      ]),
    ],
  ])('rejects %s', (_, input) => {
    expect(() => buildOutlines(input, opts)).toThrow();
  });
});

describe('the generator script', () => {
  it('refuses a --source or --retrieved that could break out of a comment, with a usage exit', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(commentSafe('api.pdok.nl/cbs/gebiedsindelingen/ogc/v1')).toBe(true);
    expect(commentSafe('2026-12-01T10:00:00Z')).toBe(true);
    for (const bad of [
      'a\nexport x',
      'a\rb',
      'a\u{0}b',
      'a\u{1f}b',
      'a\u{7f}b',
      'a\u{2028}b',
      'a\u{2029}b',
      'x'.repeat(301),
    ]) {
      expect(commentSafe(bad), JSON.stringify(bad)).toBe(false);
      const args = ['--in', '/nonexistent.geojson', '--retrieved', '2026-12-01'];
      expect(main([...args, '--source', bad])).toBe(64);
      expect(main(['--in', '/nonexistent.geojson', '--source', 'src', '--retrieved', bad])).toBe(64);
    }
  });

  it('has no way to reach the network', () => {
    const source = readFileSync(new URL('../scripts/build-province-outlines.ts', import.meta.url), 'utf8');
    for (const banned of [
      'fetch(',
      'node:http',
      'node:https',
      'node:net',
      'node:dns',
      'node:tls',
      'XMLHttpRequest',
      'WebSocket',
      'http://',
      'https://',
    ])
      expect(source, banned).not.toContain(banned);
  });
});
