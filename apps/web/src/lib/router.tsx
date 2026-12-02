import {
  type AnchorHTMLAttributes,
  createContext,
  type FormEvent,
  type FormHTMLAttributes,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { localeOf, pathOf, type Route, routeOf } from './routes.ts';

// No router library (A§15.2, F1): routeOf plus history.pushState. Links are real <a href>s and
// forms are real GET forms, so every page works without JavaScript; with it, a plain left click
// or a submit navigates in place. Another language or another origin always loads the page.

type Router = { path: string; route: Route; navigate(to: string, opts?: { replace?: boolean }): void };

const RouterContext = createContext<Router | null>(null);

export function useRouter(): Router {
  const router = useContext(RouterContext);
  if (router === null) throw new Error('useRouter outside RouterProvider');
  return router;
}

/** The route of a path; a path the server would redirect is shown as not found (links never point there). */
const routeFor = (path: string): Route => {
  const resolved = routeOf(path);
  return resolved.kind === 'route' ? resolved.route : { page: 'not_found', locale: localeOf(path) };
};

/**
 * Scrolls to the element with this id once it exists, for up to 3 s: a member page mounts its sections only after
 * `GET /me` and its own data, so the browser's one fragment scroll at load finds nothing. Returns the cancel.
 */
function scrollToId(id: string): () => void {
  const until = performance.now() + 3000;
  let frame = 0;
  const step = () => {
    const target = document.getElementById(id);
    if (target !== null) target.scrollIntoView();
    else if (performance.now() < until) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

export function RouterProvider({ initialPath, children }: { initialPath: string; children: ReactNode }) {
  const [path, setPath] = useState(initialPath);
  // The fragment of the last in-place navigation: a new object each time, so the same path with a hash scrolls again.
  const [jump, setJump] = useState<{ id: string } | null>(null);
  const route = useMemo(() => routeFor(path), [path]);
  const navigated = useRef(false);

  useEffect(() => {
    const onPop = () => {
      setJump(null);
      setPath(location.pathname + location.search);
    };
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);

  // The first load with a hash: to its element once it mounts. After an in-place navigation: to the hash's element,
  // or to the top with focus on <main> for screen readers.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on every path change and jump by design
  useEffect(() => {
    if (!navigated.current) return location.hash.length > 1 ? scrollToId(location.hash.slice(1)) : undefined;
    if (jump !== null) return scrollToId(jump.id);
    scrollTo(0, 0);
    document.getElementById('main')?.focus();
  }, [path, jump]);

  const navigate = useCallback(
    (to: string, opts?: { replace?: boolean }) => {
      const url = new URL(to, location.href);
      const resolved = routeOf(url.pathname + url.search);
      if (url.origin !== location.origin || resolved.kind !== 'route' || resolved.route.locale !== route.locale) {
        if (opts?.replace === true) location.replace(url.href);
        else location.assign(url.href);
        return;
      }
      const target = resolved.route.page === 'not_found' ? url.pathname + url.search : pathOf(resolved.route);
      navigated.current = true;
      if (opts?.replace === true) history.replaceState(null, '', target + url.hash);
      else history.pushState(null, '', target + url.hash);
      setJump(url.hash.length > 1 ? { id: url.hash.slice(1) } : null);
      setPath(target);
    },
    [route.locale],
  );

  const value = useMemo(() => ({ path, route, navigate }), [path, route, navigate]);
  return <RouterContext value={value}>{children}</RouterContext>;
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

/** An <a href> that navigates in place on a plain left click. */
export function Link({ href, onClick, ...rest }: LinkProps) {
  const { navigate } = useRouter();
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if ((rest.target !== undefined && rest.target !== '_self') || rest.download !== undefined) return;
    if (href.startsWith('#')) return; // an anchor on this page: the browser scrolls to it
    e.preventDefault();
    navigate(href);
  };
  return <a href={href} {...rest} onClick={handle} />;
}

type GetFormProps = Omit<FormHTMLAttributes<HTMLFormElement>, 'method' | 'onSubmit'> & {
  action: string;
  children: ReactNode;
};

/** A GET form that works without JavaScript and navigates in place with it. */
export function GetForm({ action, children, ...rest }: GetFormProps) {
  const { navigate } = useRouter();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const query = new URLSearchParams();
    for (const [name, value] of new FormData(e.currentTarget)) if (typeof value === 'string') query.append(name, value);
    const qs = query.toString();
    navigate(qs === '' ? action : `${action}?${qs}`);
  };
  return (
    <form method="get" action={action} {...rest} onSubmit={submit}>
      {children}
    </form>
  );
}
