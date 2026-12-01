import { AdminMe } from '@mjk/contracts';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useAction } from '../components/auth/errors.ts';
import { FormError } from '../components/auth/fields.tsx';
import { SignInMethods } from '../components/auth/SignInMethods.tsx';
import { ApiError, sendJson } from '../lib/api.ts';
import { m } from '../paraglide/messages.js';
import { Layout, screenTitle } from './Layout.tsx';
import { adminOnly, useAdminRoute } from './router.ts';
import { screens } from './screens/index.ts';

// The admin entry (A§9, A§15.1): who is signed in, or the sign-in, or "no access"; once signed in the
// shell (Layout) around the screen of the route (P3c). Sign-in here is the code and the password only:
// no sign-up form (accounts are made on the public host).

type State =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'signin' }
  | { kind: 'noaccess' }
  | { kind: 'ok'; me: AdminMe };

export function AdminApp() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [round, setRound] = useState(0);
  const { busy, failure, run } = useAction('plain');
  const { route } = useAdminRoute();
  // A moderator never sees an admin-only screen: the api would answer 403, so it is not found.
  const shown =
    state.kind === 'ok' && state.me.role !== 'admin' && adminOnly(route.page) ? { page: 'not_found' as const } : route;
  const title = state.kind === 'ok' ? `${screenTitle(shown)} · ${m.admin_title()}` : m.admin_title();

  useEffect(() => {
    document.title = title;
  }, [title]);

  // After an in-place navigation focus moves to <main> for screen readers (not on the first render).
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on every route change by design
  useEffect(() => {
    if (first.current) first.current = false;
    else document.getElementById('main')?.focus();
  }, [route]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` is the reload trigger
  useEffect(() => {
    let live = true;
    const set = (next: State) => live && setState(next);
    sendJson('GET', '/api/admin/me', undefined, AdminMe).then(
      (me) => set({ kind: 'ok', me }),
      (error: unknown) => {
        if (error instanceof ApiError && error.status === 401) set({ kind: 'signin' });
        else if (error instanceof ApiError && error.status === 403) set({ kind: 'noaccess' });
        else set({ kind: 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [round]);

  const reload = () => {
    setState({ kind: 'loading' });
    setRound((n) => n + 1);
  };
  const signOut = () =>
    void run(async () => {
      await sendJson('POST', '/api/v1/auth/signout');
      reload();
    });

  let body: ReactNode;
  switch (state.kind) {
    case 'loading':
      body = <p aria-live="polite">{m.loading()}</p>;
      break;
    case 'failed':
      body = (
        <>
          <p role="alert" className="form-error">
            {m.auth_me_failed()}
          </p>
          <button type="button" className="button" onClick={reload}>
            {m.auth_retry()}
          </button>
        </>
      );
      break;
    case 'signin':
      body = (
        <>
          <p>{m.admin_signin_intro()}</p>
          <SignInMethods locale="nl" onSignedIn={reload} />
        </>
      );
      break;
    case 'noaccess':
      body = (
        <>
          <p>{m.admin_no_access()}</p>
          <FormError failure={failure} />
          <p>
            <button type="button" className="button" disabled={busy} onClick={signOut}>
              {m.action_signout()}
            </button>
          </p>
        </>
      );
      break;
    case 'ok': {
      const Screen = shown.page === 'not_found' ? NotFound : screens[shown.page];
      return (
        <Layout
          me={state.me}
          route={shown}
          signOut={{ busy, onClick: signOut }}
          error={<FormError failure={failure} />}
        >
          <Screen route={shown} me={state.me} />
        </Layout>
      );
    }
  }
  return (
    <main id="main" className="page stack" tabIndex={-1}>
      <h1>{m.admin_title()}</h1>
      {body}
    </main>
  );
}

function NotFound() {
  return (
    <>
      <h1>{m.admin_not_found_title()}</h1>
      <p>{m.admin_not_found_text()}</p>
    </>
  );
}
