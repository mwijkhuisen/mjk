import { m } from '../../paraglide/messages.js';
import { screenTitle } from '../Layout.tsx';
import type { AdminRoute } from '../router.ts';

/** Stands in for a screen that WP 2.5 has not built yet. */
export function Placeholder({ route }: { route: AdminRoute }) {
  return (
    <>
      <h1>{screenTitle(route)}</h1>
      <p>{m.admin_placeholder()}</p>
    </>
  );
}
