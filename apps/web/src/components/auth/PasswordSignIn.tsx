import { Me, PasswordSignInRequest } from '@mjk/contracts';
import { type FormEvent, useState } from 'react';
import { sendJson } from '../../lib/api.ts';
import { m } from '../../paraglide/messages.js';
import { fieldsOf, useAction } from './errors.ts';
import { Field, FormError } from './fields.tsx';

// Sign-in by password for a member who is already known (A§9: the "confirm it's you" step), so
// there is no email field here. The sign-in page's own password form is in `SignInMethods`.

export function PasswordSignIn({ email, onSignedIn }: { email: string; onSignedIn: (me: Me) => void }) {
  const [password, setPassword] = useState('');
  const { busy, failure, setFailure, run } = useAction('password');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = PasswordSignInRequest.safeParse({ email, password });
    if (!parsed.success) {
      setFailure({ text: m.auth_err_bad_request(), fields: fieldsOf(parsed.error) });
      return;
    }
    void run(async () => {
      onSignedIn(await sendJson('POST', '/api/v1/auth/password', parsed.data, Me));
    });
  };

  return (
    <form method="post" className="stack" onSubmit={submit} noValidate>
      <Field
        label={m.field_password()}
        error={failure?.fields.password}
        name="password"
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="current-password"
        required
      />
      <FormError failure={failure} />
      <button type="submit" className="button" disabled={busy}>
        {m.action_signin()}
      </button>
    </form>
  );
}
