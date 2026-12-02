import { useEffect } from 'react';
import { EmptyStamp } from '../components/ui/EmptyStamp.tsx';
import { IconAlert, IconSearch } from '../components/ui/icons.tsx';
import { useConfig } from '../lib/config.ts';
import { GetForm, Link, useRouter } from '../lib/router.tsx';
import { pathOf } from '../lib/routes.ts';
import { type ErrorKind, errorTitleOf } from '../lib/seo/head.tsx';
import { m } from '../paraglide/messages.js';

// The not-found, bad-request and error pages: the SSR error documents (no script: plain links and a GET form)
// and the SPA's error boundary.

const TEXT = {
  not_found: { title: m.not_found_h, body: m.not_found_body },
  bad_request: { title: m.page_bad_request, body: m.bad_request_body },
  error: { title: m.page_error, body: m.error_body },
} as const;

export function ErrorPage({ kind }: { kind: ErrorKind }) {
  const text = TEXT[kind];
  const { route } = useRouter();
  const { locale } = route;
  const title = errorTitleOf(kind, useConfig().brand);
  // The error boundary replaces the page, DocumentTitle with it: the title follows here. The server's
  // error documents carry it in <head> and run no script.
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <div className="state-page">
      {kind === 'error' ? <IconAlert className="state-page__icon" /> : <EmptyStamp mark />}
      <h1>{text.title()}</h1>
      <p>{text.body()}</p>
      {kind === 'error' ? (
        // A full load, from the parsed route only (never request text).
        <a href={pathOf(route)} className="button">
          {m.error_retry()}
        </a>
      ) : (
        <GetForm action={pathOf({ page: 'search', locale, query: '' })} className="cluster">
          <div className="field">
            <label htmlFor="state-q">{m.field_q()}</label>
            <input id="state-q" name="q" type="search" />
          </div>
          <button type="submit" className="button">
            <IconSearch /> {m.action_search()}
          </button>
        </GetForm>
      )}
      <p>
        <Link href={pathOf({ page: 'home', locale })}>{m.back_home()}</Link>
      </p>
    </div>
  );
}
