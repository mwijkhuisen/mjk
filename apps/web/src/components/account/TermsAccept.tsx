import { Me, TERMS_VERSION } from '@mjk/contracts';
import { useState } from 'react';
import { sendJson } from '../../lib/api.ts';
import { type Locale, pathOf } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';

// P3d: the terms changed (A§14 "poster"). Shown on the account page while `/me` says `terms_current: false`, and in
// place of the error when a poster form gets 403 `terms_required`. Accepting posts the version this build knows;
// the server stores its own constant and answers 409 when the page is stale. `onAccepted` gets the fresh `/me`.
export function TermsAccept({ locale, onAccepted }: { locale: Locale; onAccepted: (me: Me) => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const accept = async () => {
    setBusy(true);
    setFailed(false);
    try {
      onAccepted(await sendJson('POST', '/api/v1/me/terms', { version: TERMS_VERSION }, Me));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="stack" aria-labelledby="termsaccept-h">
      <h2 id="termsaccept-h">{m.termsaccept_heading()}</h2>
      <p>{m.termsaccept_intro()}</p>
      <p>
        <a href={pathOf({ page: 'legal', locale, doc: 'terms' })} target="_blank" rel="noopener">
          {m.termsaccept_link()}
        </a>
      </p>
      {failed ? (
        <p role="alert" className="form-error">
          {m.termsaccept_err()}
        </p>
      ) : null}
      <button type="button" className="button" disabled={busy} onClick={() => void accept()}>
        {m.termsaccept_button()}
      </button>
    </section>
  );
}
