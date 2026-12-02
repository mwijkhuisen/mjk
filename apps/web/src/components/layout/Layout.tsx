import { type FocusEvent, type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react';
import { useConfig } from '../../lib/config.ts';
import { Link } from '../../lib/router.tsx';
import { inLocale, type LegalDoc, type Locale, pathOf, type Route } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { Logo } from '../brand/Logo.tsx';
import {
  IconBookmark,
  IconCheck,
  IconCross,
  IconGlobe,
  IconList,
  IconMap,
  IconMenu,
  IconPassport,
  IconSearch,
  IconUser,
} from '../ui/icons.tsx';

// The frame of every page: skip link, header, <main>, footer (A§15.5, A§13.4, ADR-0006). The header is one
// 56 px row; its menu is a <details> disclosure, so it opens and closes without JavaScript. The document is
// the same for everyone: the account item is two links, and CSS shows one by <html data-member> (src/prefs.ts).

/** A plain <a>, never Link: a language switch reloads the page (ADR-0013). */
function LanguageLink({ route, icon }: { route: Route; icon: boolean }) {
  const other: Locale = route.locale === 'nl' ? 'en' : 'nl';
  return (
    <a href={pathOf(inLocale(route, other))} hrefLang={other} lang={other}>
      {icon ? <IconGlobe /> : null}
      <span>{m.lang_switch()}</span>
    </a>
  );
}

type Item = {
  key: string;
  href: string;
  label: string;
  icon: ReactNode;
  /** 'page' on the item's own page, 'true' elsewhere in its section (a museum, a province). */
  current: 'page' | 'true' | undefined;
  audience?: string | undefined;
};

/** The section a route belongs to, for aria-current. */
function sectionOf(route: Route): string | undefined {
  switch (route.page) {
    case 'museums':
    case 'museum':
    case 'museum-reviews':
    case 'province':
      return 'museums';
    case 'map':
      return 'map';
    case 'shell':
      return route.app;
    default:
      return undefined;
  }
}

/** The one list the bar and the menu panel both render, so they cannot drift. */
function itemsOf(route: Route): { main: Item[]; account: Item[] } {
  const { locale } = route;
  const here = sectionOf(route);
  const path = pathOf(route).split('?')[0];
  const item = (key: string, href: string, label: string, icon: ReactNode, audience?: string): Item => ({
    key,
    href,
    label,
    icon,
    current: here !== key ? undefined : href === path ? 'page' : 'true',
    audience,
  });
  return {
    main: [
      item('museums', pathOf({ page: 'museums', locale, query: '' }), m.page_museums(), <IconList />),
      item('map', pathOf({ page: 'map', locale, query: '' }), m.page_map(), <IconMap />),
      item('passport', pathOf({ page: 'shell', locale, app: 'passport' }), m.page_passport(), <IconPassport />),
      item('wishlist', pathOf({ page: 'shell', locale, app: 'wishlist' }), m.page_wishlist(), <IconBookmark />),
    ],
    account: [
      item('signin', pathOf({ page: 'shell', locale, app: 'signin' }), m.page_signin(), <IconUser />, 'nav-visitor'),
      item('account', pathOf({ page: 'shell', locale, app: 'account' }), m.nav_account(), <IconUser />, 'nav-member'),
    ],
  };
}

function NavItem({ item, icon }: { item: Item; icon: boolean }) {
  return (
    <li className={item.audience}>
      <Link href={item.href} aria-current={item.current}>
        {icon ? item.icon : null}
        <span>{item.label}</span>
      </Link>
    </li>
  );
}

export function Layout({ route, children }: { route: Route; children: ReactNode }) {
  const { brand } = useConfig();
  const { locale } = route;
  const legal = (doc: LegalDoc) => pathOf({ page: 'legal', locale, doc });
  const { main, account } = itemsOf(route);
  const searchHref = pathOf({ page: 'search', locale, query: '' });

  // Client only, after hydration. The <details> keeps no React state: with JavaScript off the browser opens
  // and closes it by itself, so `open` is never a prop. A client-side navigation from the menu closes it.
  const menu = useRef<HTMLDetailsElement>(null);
  const seen = useRef<string | null>(null);
  const here = pathOf(route);
  useEffect(() => {
    if (seen.current !== null && seen.current !== here) menu.current?.removeAttribute('open');
    seen.current = here;
  }, [here]);
  const onKeyDown = (e: KeyboardEvent<HTMLDetailsElement>) => {
    if (e.key !== 'Escape' || !e.currentTarget.open) return;
    e.currentTarget.removeAttribute('open');
    e.currentTarget.querySelector('summary')?.focus();
  };
  // Focus that leaves the open menu (Tab past its last row) closes it, so the panel never covers the focused
  // element (WCAG 2.4.11). Only a target outside counts: a click on a row may blur with no relatedTarget
  // (WebKit focuses no link on click), and closing then would hide the link before its click lands.
  const onBlur = (e: FocusEvent<HTMLDetailsElement>) => {
    const to = e.relatedTarget;
    if (to instanceof Node && !e.currentTarget.contains(to)) e.currentTarget.removeAttribute('open');
  };

  const promises = [m.footer_promise_ads(), m.footer_promise_free(), m.footer_promise_hobby()];
  return (
    <>
      <a className="skip-link" href="#main">
        {m.skip_link()}
      </a>
      <header className="masthead">
        <Link className="masthead__home" href={pathOf({ page: 'home', locale })}>
          <Logo brand={brand} />
        </Link>
        <nav className="masthead__nav" aria-label={m.nav_main()}>
          <ul className="masthead__bar">
            {main.map((i) => (
              <NavItem key={i.key} item={i} icon={false} />
            ))}
            <li className="masthead__search">
              <Link href={searchHref}>
                <IconSearch />
                <span>{m.page_search()}</span>
              </Link>
            </li>
            {account.map((i) => (
              <NavItem key={i.key} item={i} icon={false} />
            ))}
            <li>
              <LanguageLink route={route} icon={false} />
            </li>
          </ul>
          <Link className="masthead__search-phone" href={searchHref}>
            <IconSearch />
            <span className="visually-hidden">{m.page_search()}</span>
          </Link>
          <details className="menu" ref={menu} onKeyDown={onKeyDown} onBlur={onBlur}>
            <summary className="menu__button">
              <IconMenu className="menu__icon-open" />
              <IconCross className="menu__icon-close" />
              <span className="visually-hidden menu__label-open">{m.nav_menu()}</span>
              <span className="visually-hidden menu__label-close">{m.nav_menu_close()}</span>
            </summary>
            <ul className="menu__panel">
              {main.map((i) => (
                <NavItem key={i.key} item={i} icon />
              ))}
              <li className="menu__rule" aria-hidden="true" />
              {account.map((i) => (
                <NavItem key={i.key} item={i} icon />
              ))}
              <li>
                <LanguageLink route={route} icon />
              </li>
            </ul>
          </details>
        </nav>
      </header>
      <main id="main" tabIndex={-1} className="page">
        {children}
      </main>
      <footer className="site-footer">
        <div className="site-footer__inner">
          <Logo brand={brand} />
          <ul className="site-footer__promises">
            {promises.map((text) => (
              <li key={text}>
                <IconCheck />
                <span>{text}</span>
              </li>
            ))}
          </ul>
          <div className="site-footer__legal">
            <p>{m.footer_not_affiliated()}</p>
            <p>{m.footer_disclaimer()}</p>
          </div>
          <nav aria-label={m.nav_footer()}>
            <ul className="site-footer__links">
              <li>
                <Link href={legal('about')}>{m.page_about({ brand })}</Link>
              </li>
              <li>
                <Link href={legal('contact')}>{m.page_contact()}</Link>
              </li>
              <li>
                <Link href={legal('privacy')}>{m.page_privacy()}</Link>
              </li>
              <li>
                <Link href={legal('terms')}>{m.page_terms()}</Link>
              </li>
              <li>
                <Link href={legal('reviews')}>{m.page_reviews()}</Link>
              </li>
              <li>
                <LanguageLink route={route} icon={false} />
              </li>
            </ul>
          </nav>
        </div>
      </footer>
    </>
  );
}

/** While a client-side navigation loads its data. */
export function Loading() {
  return <p aria-live="polite">{m.loading()}</p>;
}
