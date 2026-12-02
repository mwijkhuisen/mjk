import { PROVINCE_CODES, type Progress, type ProvinceCode } from '@mjk/contracts';
import { describe, expect, it } from 'vitest';
import { type Badge, badgesOf } from '../src/lib/badges.ts';

type Row = { code: ProvinceCode | null; n: number; visited: number };
const progress = (all_time: number, rows: Row[] | null = []): Progress => ({
  list: rows === null ? null : { published_on: '2026-11-01', n: 100, visited: 0, provinces: rows },
  all_time,
  years: [],
});
const ids = (bs: Badge[]) =>
  bs.map((b) => (b.kind === 'milestone' ? `m${b.n}` : b.kind === 'province' ? b.code : b.kind));
const all12 = (visited: number): Row[] => PROVINCE_CODES.map((code) => ({ code, n: 5, visited }));

describe('badgesOf', () => {
  it.each([
    [9, [], 'm10', 1],
    [10, ['m10'], 'm25', 15],
    [24, ['m10'], 'm25', 1],
    [25, ['m10', 'm25'], 'm50', 25],
    [49, ['m10', 'm25'], 'm50', 1],
    [50, ['m10', 'm25', 'm50'], 'm100', 50],
    [99, ['m10', 'm25', 'm50'], 'm100', 1],
  ])('all_time %i', (n, earned, next, toGo) => {
    const bs = badgesOf(progress(n, null));
    expect(ids(bs)).toEqual([...earned, next]);
    expect(bs.at(-1)).toMatchObject({ earned: false, toGo });
  });

  it('has no next milestone at 100', () => {
    const bs = badgesOf(progress(100, null));
    expect(ids(bs)).toEqual(['m10', 'm25', 'm50', 'm100']);
    expect(bs.every((b) => b.earned)).toBe(true);
  });

  it('a province is a goal at n-1 and earned at n', () => {
    const goal = badgesOf(progress(0, [{ code: 'NL-FL', n: 4, visited: 3 }]));
    expect(goal).toContainEqual({ kind: 'province', code: 'NL-FL', earned: false, toGo: 1 });
    const done = badgesOf(progress(0, [{ code: 'NL-FL', n: 4, visited: 4 }]));
    expect(done).toContainEqual({ kind: 'province', code: 'NL-FL', earned: true, toGo: 0 });
  });

  it('never completes or aims at a province with n = 0', () => {
    const bs = badgesOf(progress(0, [{ code: 'NL-FL', n: 0, visited: 0 }]));
    expect(ids(bs).filter((i) => i.startsWith('NL-'))).toEqual([]);
  });

  it('picks the fewest to go, ties by code', () => {
    const bs = badgesOf(
      progress(0, [
        { code: 'NL-ZH', n: 5, visited: 3 },
        { code: 'NL-DR', n: 5, visited: 3 },
        { code: 'NL-UT', n: 9, visited: 1 },
      ]),
    );
    expect(ids(bs).filter((i) => i.startsWith('NL-'))).toEqual(['NL-DR']);
  });

  it('all twelve at 12 provinces visited, not at 11', () => {
    expect(ids(badgesOf(progress(0, all12(1))))).toContain('all_provinces');
    const eleven = badgesOf(progress(0, all12(1).slice(1)));
    expect(eleven.at(-1)).toEqual({ kind: 'all_provinces', earned: false, toGo: 1 });
  });

  it('ignores the null row', () => {
    const bs = badgesOf(progress(0, [{ code: null, n: 3, visited: 3 }, ...all12(1).slice(1)]));
    expect(ids(bs).filter((i) => i.startsWith('NL-'))).not.toContain('null');
    expect(bs.at(-1)).toMatchObject({ kind: 'all_provinces', toGo: 1 });
    expect(bs.some((b) => b.kind === 'province' && b.earned)).toBe(false);
  });

  it('list null gives milestones only', () => {
    expect(badgesOf(progress(30, null)).every((b) => b.kind === 'milestone')).toBe(true);
  });

  it('orders milestones, provinces, all twelve, then the goals', () => {
    const rows = all12(5).map((r, i) => (i === 0 ? { ...r, visited: 4 } : r));
    expect(ids(badgesOf(progress(30, rows)))).toEqual([
      'm10',
      'm25',
      ...PROVINCE_CODES.slice(1),
      'all_provinces',
      'm50',
      'NL-DR',
    ]);
  });
});
