import { PROVINCE_CODES, type Progress, type ProvinceCode } from '@mjk/contracts';

export const MILESTONES = [10, 25, 50, 100] as const;
export type Milestone = (typeof MILESTONES)[number];

export type Badge =
  | { kind: 'milestone'; n: Milestone; earned: boolean; toGo: number }
  | { kind: 'province'; code: ProvinceCode; earned: boolean; toGo: number }
  | { kind: 'all_provinces'; earned: boolean; toGo: number };

type ProvinceBadge = Extract<Badge, { kind: 'province' }>;

/** Badges are derived from the progress, never stored: the earned ones, then at most one goal per kind. */
export function badgesOf(progress: Progress): Badge[] {
  const ms = MILESTONES.map(
    (n): Badge => ({ kind: 'milestone', n, earned: progress.all_time >= n, toGo: Math.max(0, n - progress.all_time) }),
  );
  const earned: Badge[] = ms.filter((b) => b.earned);
  const goals: Badge[] = [];
  const nextMilestone = ms.find((b) => !b.earned);
  if (nextMilestone) goals.push(nextMilestone);

  const list = progress.list;
  if (list) {
    const provinces: ProvinceBadge[] = [];
    for (const p of list.provinces) {
      if (p.code === null || p.n <= 0) continue;
      provinces.push({ kind: 'province', code: p.code, earned: p.visited >= p.n, toGo: Math.max(0, p.n - p.visited) });
    }
    provinces.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    earned.push(...provinces.filter((b) => b.earned));

    const visited = new Set(list.provinces.filter((p) => p.visited >= 1).map((p) => p.code));
    const count = PROVINCE_CODES.filter((c) => visited.has(c)).length;
    const all: Badge = {
      kind: 'all_provinces',
      earned: count >= PROVINCE_CODES.length,
      toGo: PROVINCE_CODES.length - count,
    };
    if (all.earned) earned.push(all);

    // the open province with the fewest to go; the sort keeps code order for ties
    let next: ProvinceBadge | undefined;
    for (const b of provinces) if (!b.earned && (!next || b.toGo < next.toGo)) next = b;
    if (next) goals.push(next);
    if (!all.earned) goals.push(all);
  }
  return [...earned, ...goals];
}
