import { describe, expect, it } from 'vitest';
import { AdminPhotoQueue, AdminPhotoQueueQuery, AdminQueueSummary } from '../src/index.ts';

const id = '0194f2c0-0000-7000-8000-000000000001';
const item = {
  id,
  review_id: id,
  museum_name: 'Rijksmuseum',
  author_handle: 'jan_1',
  alt_text: null,
  width: 800,
  height: 600,
  age_s: 30,
  author_approved: 0,
};
const summary = {
  photos: { count: 2, oldest_age_s: 10 },
  notices: { count: 0, urgent: 0, oldest_age_s: null },
  changes: { count: 4, reports: 1, oldest_age_s: 99 },
  matches: null,
  appeals: null,
};
const paths = (
  s: { safeParse: (v: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[] }[] } } },
  v: unknown,
) => {
  const r = s.safeParse(v);
  return r.success ? null : r.error?.issues.map((i) => i.path.join('.'));
};

describe('AdminQueueSummary', () => {
  it('accepts a moderator (appeals null) and an admin', () => {
    expect(paths(AdminQueueSummary, summary)).toBeNull();
    expect(paths(AdminQueueSummary, { ...summary, appeals: { count: 3 } })).toBeNull();
  });
  it('refuses negative counts, a missing appeals key and unknown keys', () => {
    expect(paths(AdminQueueSummary, { ...summary, photos: { count: -1, oldest_age_s: null } })).toEqual([
      'photos.count',
    ]);
    const { appeals: _a, ...no } = summary;
    expect(paths(AdminQueueSummary, no)).toEqual(['appeals']);
    expect(paths(AdminQueueSummary, { ...summary, x: 1 })).toEqual(['']);
  });
  it('takes changes and an admin-only matches count', () => {
    expect(paths(AdminQueueSummary, { ...summary, matches: { count: 2 } })).toBeNull();
    const { changes: _c, ...no } = summary;
    expect(paths(AdminQueueSummary, no)).toEqual(['changes']);
    expect(paths(AdminQueueSummary, { ...summary, changes: { count: 1, reports: -1, oldest_age_s: null } })).toEqual([
      'changes.reports',
    ]);
    expect(paths(AdminQueueSummary, { ...summary, matches: { count: -1 } })).toEqual(['matches.count']);
  });
});

describe('AdminPhotoQueue', () => {
  it('accepts items with a null author and alt text', () => {
    expect(paths(AdminPhotoQueue, { items: [{ ...item, author_handle: null }], next_cursor: null })).toBeNull();
  });
  it('refuses a bad item', () => {
    expect(paths(AdminPhotoQueue, { items: [{ ...item, width: 0 }], next_cursor: null })).toEqual(['items.0.width']);
    expect(paths(AdminPhotoQueue, { items: [{ ...item, age_s: -1 }], next_cursor: null })).toEqual(['items.0.age_s']);
    expect(paths(AdminPhotoQueue, { items: [{ ...item, review_id: null }], next_cursor: null })).toEqual([
      'items.0.review_id',
    ]);
  });
});

describe('AdminPhotoQueueQuery', () => {
  it('defaults the limit and takes strings', () => {
    expect(AdminPhotoQueueQuery.parse({})).toEqual({ limit: 20 });
    expect(AdminPhotoQueueQuery.parse({ cursor: 'abc_-1', limit: '50' })).toEqual({ cursor: 'abc_-1', limit: 50 });
  });
  it('refuses a bad cursor, limit and key', () => {
    expect(paths(AdminPhotoQueueQuery, { cursor: 'a b' })).toEqual(['cursor']);
    expect(paths(AdminPhotoQueueQuery, { limit: '51' })).toEqual(['limit']);
    expect(paths(AdminPhotoQueueQuery, { limit: 20 })).toEqual(['limit']);
    expect(paths(AdminPhotoQueueQuery, { state: 'open' })).toEqual(['']);
  });
});
