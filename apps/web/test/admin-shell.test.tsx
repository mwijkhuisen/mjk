import type { AdminMe } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Layout } from '../src/admin/Layout.tsx';
import type { AdminRoute } from '../src/admin/router.ts';
import { screens } from '../src/admin/screens/index.ts';
import { setLocale } from '../src/paraglide/runtime.js';

const ID = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5c';

const html = (role: AdminMe['role'], route: AdminRoute) => {
  setLocale('nl', { reload: false });
  const me: AdminMe = { handle: 'beheer_1', role };
  const Screen = route.page === 'not_found' ? () => null : screens[route.page];
  return renderToStaticMarkup(
    <Layout me={me} route={route} signOut={{ busy: false, onClick: () => {} }}>
      <Screen route={route} me={me} />
    </Layout>,
  );
};
const hrefs = (markup: string) => [...markup.matchAll(/<a href="([^"]*)"/g)].map((x) => x[1]);

describe('the admin shell', () => {
  it('shows an admin every section', () => {
    expect(hrefs(html('admin', { page: 'queue' }))).toEqual([
      '/',
      '/fotos',
      '/meldingen',
      '/wijzigingen',
      '/bezwaren',
      '/leden',
      '/uitnodigingen',
      '/logboek',
      '/plaatsen',
      '/musea',
      '/synchronisaties',
      '/koppelen',
      '/lijsten',
      '/status',
    ]);
  });

  it('hides the admin-only sections from a moderator', () => {
    const links = hrefs(html('moderator', { page: 'queue' }));
    expect(links).toEqual(['/', '/fotos', '/meldingen', '/wijzigingen', '/leden', '/plaatsen', '/status']);
    for (const hidden of [
      '/bezwaren',
      '/uitnodigingen',
      '/logboek',
      '/musea',
      '/synchronisaties',
      '/koppelen',
      '/lijsten',
    ])
      expect(links).not.toContain(hidden);
  });

  it('shows the account line, sign-out and one heading from messages', () => {
    const markup = html('moderator', { page: 'photos' });
    expect(markup).toContain('Ingelogd als beheer_1 (moderator).');
    expect(markup).toContain('Uitloggen');
    expect(markup.match(/<h1/g)).toHaveLength(1);
    expect(markup).toContain('<h1>Foto&#x27;s</h1>');
    expect(markup).toContain('<main id="main"');
  });

  it('marks the section of a detail route as current', () => {
    expect(html('admin', { page: 'member', id: ID })).toContain('<a href="/leden" aria-current="page">');
    expect(html('admin', { page: 'notice', id: ID })).toContain('<a href="/meldingen" aria-current="page">');
    expect(html('admin', { page: 'museum', id: ID })).toContain('<a href="/musea" aria-current="page">');
    expect(html('admin', { page: 'sync', id: '7' })).toContain('<a href="/synchronisaties" aria-current="page">');
    expect(html('admin', { page: 'photos' })).not.toContain('href="/leden" aria-current');
  });

  it('renders every route with its heading and no style attribute or element', () => {
    for (const route of [
      { page: 'queue' },
      { page: 'photos' },
      { page: 'notices' },
      { page: 'notice', id: ID },
      { page: 'appeals' },
      { page: 'members' },
      { page: 'member', id: ID },
      { page: 'invites' },
      { page: 'audit' },
      { page: 'posting' },
      { page: 'museums' },
      { page: 'museum', id: ID },
      { page: 'changes' },
      { page: 'syncs' },
      { page: 'sync', id: '7' },
      { page: 'matches' },
      { page: 'lists' },
      { page: 'status' },
    ] satisfies AdminRoute[]) {
      const markup = html('admin', route);
      expect(markup).toContain('<h1>');
      expect(markup).not.toMatch(/\sstyle=|<style|<script/);
    }
  });
});
