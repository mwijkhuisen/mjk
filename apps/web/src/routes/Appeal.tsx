import { AppealForm } from '../components/moderation/AppealForm.tsx';
import type { Route } from '../lib/routes.ts';
import { m } from '../paraglide/messages.js';

// The appeal page (P3c, DSA art. 20): `/bezwaar#<reference>`. The reference is in the fragment and is read by the
// form after hydration; the server render holds the heading and the intro only.

export function Appeal({ route }: { route: Extract<Route, { page: 'appeal' }> }) {
  return (
    <div className="stack">
      <h1>{m.appeal_h()}</h1>
      <p>{m.appeal_intro()}</p>
      <AppealForm locale={route.locale} />
    </div>
  );
}
