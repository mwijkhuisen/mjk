import { describe, expect, it } from 'vitest';
import { adminMediaOrigin, previewUrl } from '../src/admin/media.ts';
import { type AdminRoute, adminOnly, adminPathOf, adminRouteOf } from '../src/admin/router.ts';

const ID = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5c';
const NF: AdminRoute = { page: 'not_found' };

const ROUTES: [string, AdminRoute][] = [
  ['/', { page: 'queue' }],
  ['/fotos', { page: 'photos' }],
  ['/meldingen', { page: 'notices' }],
  [`/meldingen/${ID}`, { page: 'notice', id: ID }],
  ['/bezwaren', { page: 'appeals' }],
  ['/leden', { page: 'members' }],
  [`/leden/${ID}`, { page: 'member', id: ID }],
  ['/uitnodigingen', { page: 'invites' }],
  ['/logboek', { page: 'audit' }],
  ['/plaatsen', { page: 'posting' }],
  ['/musea', { page: 'museums' }],
  [`/musea/${ID}`, { page: 'museum', id: ID }],
  ['/wijzigingen', { page: 'changes' }],
  ['/synchronisaties', { page: 'syncs' }],
  ['/synchronisaties/1', { page: 'sync', id: '1' }],
  ['/synchronisaties/123456789012345678', { page: 'sync', id: '123456789012345678' }],
  ['/koppelen', { page: 'matches' }],
  ['/lijsten', { page: 'lists' }],
  ['/status', { page: 'status' }],
];

describe('the admin router', () => {
  it.each(ROUTES)('%s resolves and prints back', (path, route) => {
    expect(adminRouteOf(path)).toEqual(route);
    expect(adminPathOf(route)).toBe(path);
  });

  it.each([
    '',
    'fotos',
    '/fotos/',
    '/Fotos',
    '/foto',
    '/fotos/x',
    '/fotos/0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5c',
    '/meldingen/',
    '/meldingen/1',
    `/meldingen/${ID}/`,
    `/meldingen/${ID}/extra`,
    `/leden/${ID.toUpperCase()}`,
    `/leden/${ID.replace('a', 'A')}`,
    `/leden/${ID}x`,
    `/leden/x${ID}`,
    `/leden/${ID.slice(1)}`,
    `/bezwaren/${ID}`,
    '/leden/%30191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5c',
    '/%66otos',
    '/fotos%2F',
    '/fotos?x=1',
    '/fotos#a',
    '//fotos',
    '/__proto__',
    '/constructor',
    '/toString',
    '/api/admin/me',
    '/en/map',
    '/musea/',
    '/musea/1',
    `/musea/${ID.toUpperCase()}`,
    `/musea/${ID}/x`,
    '/wijzigingen/1',
    `/wijzigingen/${ID}`,
    '/synchronisaties/',
    '/synchronisaties/0',
    '/synchronisaties/01',
    '/synchronisaties/-1',
    '/synchronisaties/1.5',
    '/synchronisaties/1e3',
    '/synchronisaties/1234567890123456789',
    `/synchronisaties/${ID}`,
    '/synchronisaties/1/2',
    '/koppelen/1',
    '/lijsten/1',
    '/status/1',
    '/Status',
  ])('%j is not found', (path) => {
    expect(adminRouteOf(path)).toEqual(NF);
  });

  it('resolves a hostile 16 KB path to not found at once', () => {
    const N = 16_000;
    const started = performance.now();
    for (const path of [
      '/'.repeat(N),
      `${'/'.repeat(N)}x/`,
      `/fotos${'/'.repeat(N)}x`,
      `/leden/${'a'.repeat(N)}`,
      `/${'%2F'.repeat(N / 3)}`,
      `/leden/${ID}${'/'.repeat(N)}`,
      `/synchronisaties/${'9'.repeat(N)}`,
      `/musea/${'a'.repeat(N)}`,
    ]) {
      expect(adminRouteOf(path)).toEqual(NF);
    }
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('marks the admin-only pages', () => {
    expect(
      ['appeals', 'invites', 'audit', 'museums', 'museum', 'syncs', 'sync', 'matches', 'lists'].every((p) =>
        adminOnly(p as never),
      ),
    ).toBe(true);
    expect(
      ['queue', 'photos', 'notices', 'notice', 'members', 'member', 'posting', 'changes', 'status'].some((p) =>
        adminOnly(p as never),
      ),
    ).toBe(false);
  });
});

describe('the admin media helpers', () => {
  it.each([
    ['admin.example.nl', 'https://media.example.nl'],
    ['admin.mjk.test', 'https://media.mjk.test'],
    ['mjk.test', 'https://media.mjk.test'],
    ['localhost', 'https://media.localhost'],
    ['administrator.example', 'https://media.administrator.example'],
    ['admin.admin.example', 'https://media.admin.example'],
  ])('adminMediaOrigin(%s) is %s', (host, origin) => {
    expect(adminMediaOrigin(host)).toBe(origin);
  });

  it('builds the preview path', () => {
    expect(previewUrl(ID, 400)).toBe(`/api/admin/media/${ID}/preview?w=400`);
    expect(previewUrl(ID, 1200)).toBe(`/api/admin/media/${ID}/preview?w=1200`);
  });
});
