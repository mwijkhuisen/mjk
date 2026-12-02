import { CodeRequest, Me, PasswordSignInRequest } from '@mjk/contracts';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { sendJson } from '../../lib/api.ts';
import type { Locale } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { Altcha } from './Altcha.tsx';
import { CodeStep } from './CodeStep.tsx';
import { fieldsOf, useAction } from './errors.ts';
import { Field, FormError } from './fields.tsx';
import { PasskeySignIn } from './PasskeySignIn.tsx';

// The ways in (A§9) in one card, shared by the public sign-in page and the admin entry (which never
// offers the sign-up form): a passkey first (only where the browser can), then one email field
// with a code (ALTCHA, then the 6 digits) or, after "Use a password", the password. The one email
// field carries the `webauthn` autofill token, so a passkey in the browser's or the password
// manager's list can be picked there; `Reauth` never renders it. Password sign-in has no ALTCHA.

export function SignInMethods({ locale, onSignedIn }: { locale: Locale; onSignedIn: (me: Me) => void }) {
  const [mode, setMode] = useState<'code' | 'password'>('code');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [payload, setPayload] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const codeAction = useAction('plain');
  const passwordAction = useAction('password');
  const form = useRef<HTMLFormElement>(null);

  // The reveal moves focus to the first field still to fill: the address when it is empty, else the password.
  useEffect(() => {
    if (mode !== 'password') return;
    const address = form.current?.querySelector<HTMLInputElement>('input[name="email"]');
    const target =
      address?.value === '' ? address : form.current?.querySelector<HTMLInputElement>('input[name="password"]');
    target?.focus();
  }, [mode]);

  const switchTo = (next: 'code' | 'password') => {
    setPassword('');
    setPayload(null);
    codeAction.setFailure(null);
    passwordAction.setFailure(null);
    setMode(next);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (mode === 'password') {
      const parsed = PasswordSignInRequest.safeParse({ email, password });
      if (!parsed.success) {
        passwordAction.setFailure({ text: m.auth_err_bad_request(), fields: fieldsOf(parsed.error) });
        return;
      }
      void passwordAction.run(async () => {
        onSignedIn(await sendJson('POST', '/api/v1/auth/password', parsed.data, Me));
      });
      return;
    }
    const parsed = CodeRequest.safeParse({ email, purpose: 'signin', altcha: payload ?? '', locale });
    if (!parsed.success) {
      codeAction.setFailure({ text: m.auth_err_bad_request(), fields: fieldsOf(parsed.error) });
      return;
    }
    void codeAction.run(async () => {
      // Single use: the next try solves a new challenge, whatever this one's answer.
      setPayload(null);
      setRound((n) => n + 1);
      await sendJson('POST', '/api/v1/auth/code', parsed.data);
      setSentTo(parsed.data.email);
    });
  };

  const { busy, failure } = mode === 'password' ? passwordAction : codeAction;

  if (sentTo !== null) {
    return (
      <section className="card stack signin-card">
        <CodeStep
          locale={locale}
          email={sentTo}
          purpose="signin"
          onVerified={onSignedIn}
          onBack={() => setSentTo(null)}
        />
      </section>
    );
  }

  return (
    <section className="card stack signin-card">
      <PasskeySignIn onSignedIn={onSignedIn} />
      <form ref={form} method="post" className="stack" onSubmit={submit} noValidate>
        <Field
          label={m.field_email()}
          {...(mode === 'code' ? { hint: m.auth_code_intro() } : {})}
          error={failure?.fields.email}
          name="email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="username webauthn"
          autoCapitalize="none"
          spellCheck={false}
          required
        />
        {mode === 'password' ? (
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
        ) : (
          <Altcha key={round} locale={locale} onPayload={setPayload} />
        )}
        <FormError failure={failure} />
        <button type="submit" className="button" disabled={busy || (mode === 'code' && payload === null)}>
          {mode === 'password' ? m.action_signin() : m.action_send_code()}
        </button>
        <button
          type="button"
          className="link-button"
          onClick={() => switchTo(mode === 'password' ? 'code' : 'password')}
        >
          {mode === 'password' ? m.auth_use_code() : m.auth_use_password()}
        </button>
      </form>
    </section>
  );
}
