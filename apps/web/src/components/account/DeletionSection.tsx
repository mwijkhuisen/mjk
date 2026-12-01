import { DeletionRequest, type MeUser } from '@mjk/contracts';
import { type FormEvent, useState } from 'react';
import { endSession, sendJson } from '../../lib/api.ts';
import { clearHint } from '../../lib/member.ts';
import { m } from '../../paraglide/messages.js';
import { fieldsOf, useAction } from '../auth/errors.ts';
import { Field, FormError } from '../auth/fields.tsx';

// "Account verwijderen" (A§13.5, D10): the choice, what stays, a fresh code to the member's own address, then the
// code with the choice. The code replaces the "confirm it's you" step. On 202 the session is gone at once.

export function DeletionSection({ user, onDeleted }: { user: MeUser; onDeleted: () => void }) {
  const [choice, setChoice] = useState<'all' | 'keep'>('all');
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const { busy, failure, setFailure, run } = useAction('delete');

  const send = () =>
    void run(async () => {
      await sendJson('POST', '/api/v1/me/deletion/code');
      setSent(true);
    });

  const confirm = (event: FormEvent) => {
    event.preventDefault();
    const parsed = DeletionRequest.safeParse({ code, choice });
    if (!parsed.success) {
      setFailure({ text: m.auth_err_bad_request(), fields: fieldsOf(parsed.error) });
      return;
    }
    void run(async () => {
      await endSession(() => sendJson('POST', '/api/v1/me/deletion', parsed.data));
      clearHint(); // the session is gone: the hint, the fold flag and the marks go with it
      onDeleted();
    });
  };

  return (
    <section className="stack" aria-labelledby="account-delete">
      <h2 id="account-delete">{m.delete_h()}</h2>
      <p>{m.delete_intro()}</p>
      <fieldset className="choice-group stack">
        <legend>{m.delete_choice_legend()}</legend>
        <label className="choice">
          <input type="radio" name="choice" checked={choice === 'all'} onChange={() => setChoice('all')} />
          {m.delete_choice_all()}
        </label>
        <label className="choice">
          <input type="radio" name="choice" checked={choice === 'keep'} onChange={() => setChoice('keep')} />
          {m.delete_choice_keep()}
        </label>
      </fieldset>
      {choice === 'keep' ? (
        <p role="note" className="notice">
          {m.delete_keep_warning()}
        </p>
      ) : null}
      <h3>{m.delete_stays_h()}</h3>
      <ul>
        <li>{m.delete_stays_notices()}</li>
        <li>{m.delete_stays_ip()}</li>
        <li>{m.delete_stays_audit()}</li>
        <li>{m.delete_stays_backups()}</li>
        <li>{m.delete_stays_handle()}</li>
      </ul>
      <p>
        <strong>{m.delete_irreversible()}</strong>
      </p>
      {sent ? (
        <form method="post" className="stack" onSubmit={confirm} noValidate>
          <p role="status">{m.delete_code_sent({ email: user.email })}</p>
          <Field
            label={m.field_code()}
            hint={m.field_hint_code()}
            error={failure?.fields.code}
            className="code-input"
            name="code"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            required
          />
          <FormError failure={failure} />
          <button type="submit" className="button" disabled={busy}>
            {m.delete_confirm()}
          </button>
        </form>
      ) : (
        <>
          <FormError failure={failure} />
          <button type="button" className="button" disabled={busy} onClick={send}>
            {m.action_send_code()}
          </button>
        </>
      )}
    </section>
  );
}
