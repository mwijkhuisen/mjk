import { GROUND_KINDS, GROUNDS, type GroundKind, type REPORT_CATEGORIES } from '@mjk/contracts';
import {
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useCallback,
  useEffect,
  useId,
  useState,
} from 'react';
import type { z } from 'zod';
import { groundText, KIND, TYPE } from '../../components/moderation/labels.ts';
import { ApiError, ApiFailure, getJson } from '../../lib/api.ts';
import { formatDateTime } from '../../lib/format.ts';
import { m } from '../../paraglide/messages.js';

// What the admin screens share (P3c E5): fixed error texts by api code, paged loading, the form parts and the
// ground-and-facts fields. Every user text is passed as a child, so it is one text node.

export const when = (iso: string): string => formatDateTime(iso, 'nl');

export const ageText = (s: number): string =>
  s < 3_600
    ? m.admin_age_minutes({ n: String(Math.max(1, Math.floor(s / 60))) })
    : s < 86_400
      ? m.admin_age_hours({ n: String(Math.floor(s / 3_600)) })
      : m.admin_age_days({ n: String(Math.floor(s / 86_400)) });

/** Every action type's name, by name from the record. */
export const ACTION_LABEL = {
  ...TYPE,
  approve: m.admin_type_approve,
  restore: m.admin_type_restore,
  unban: m.admin_type_unban,
} as const;

export const CATEGORY: Record<(typeof REPORT_CATEGORIES)[number], () => string> = {
  copyright: m.report_cat_copyright,
  portrait: m.report_cat_portrait,
  privacy: m.report_cat_privacy,
  defamation: m.report_cat_defamation,
  csam: m.report_cat_csam,
  threat: m.report_cat_threat,
  other_illegal: m.report_cat_other_illegal,
  terms: m.report_cat_terms,
};

/** A failed call as one fixed line and, per field the api named, a fixed line. */
export type Fail = { text: string; fields: Record<string, string> };

export function failOf(error: unknown): Fail {
  // A failed GET carries only its status.
  if (error instanceof ApiFailure) {
    const text =
      error.status === 403
        ? m.admin_err_forbidden()
        : error.status === 404
          ? m.admin_err_not_found()
          : error.status === 400
            ? m.admin_err_invalid()
            : m.auth_err_generic();
    return { text, fields: {} };
  }
  if (!(error instanceof ApiError))
    return { text: error instanceof TypeError ? m.auth_err_network() : m.auth_err_generic(), fields: {} };
  const fields = Object.fromEntries(error.fields.map((f) => [f, m.admin_err_field()]));
  switch (error.code) {
    case 'unauthorized':
      return { text: m.auth_err_session(), fields };
    case 'forbidden':
      return { text: m.admin_err_forbidden(), fields };
    case 'not_found':
      return { text: m.admin_err_not_found(), fields };
    case 'conflict':
      return { text: m.admin_err_conflict(), fields };
    case 'invalid':
    case 'bad_request':
      return { text: m.admin_err_invalid(), fields };
    case 'rate_limited':
      return { text: m.admin_err_rate_limited(), fields };
    case 'unavailable':
      return { text: m.admin_err_unavailable(), fields };
    default:
      return { text: m.auth_err_generic(), fields };
  }
}

/** The fixed line, then the refusal's codes as the api named them (server data, a text node, not a UI string). */
export function ErrorLine({ fail }: { fail: Fail | null }) {
  if (fail === null) return null;
  const codes = Object.keys(fail.fields);
  return (
    <p role="alert" className="form-error">
      {fail.text}
      {codes.length === 0 ? null : ` (${codes.join(', ')})`}
    </p>
  );
}

/** One request at a time; a throw becomes `fail`. Resolves true on success. */
export function useDo() {
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<Fail | null>(null);
  const run = useCallback(async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setFail(null);
    try {
      await fn();
      return true;
    } catch (error) {
      setFail(failOf(error));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, fail, run };
}

export type Load<T> = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; data: T; reload: () => void };

/** One GET, validated; `reload` fetches it again (the old data stays on screen meanwhile). */
export function useLoad<S extends z.ZodType>(path: string, schema: S): Load<z.output<S>> {
  const [data, setData] = useState<z.output<S> | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` is the reload trigger; the schema is a constant
  useEffect(() => {
    let live = true;
    setFailed(false);
    getJson(path, schema).then(
      (v) => live && setData(v),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [path, round]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  if (data !== undefined) return { state: 'ready', data, reload };
  return failed ? { state: 'failed' } : { state: 'loading' };
}

/** The loading line, the failure, or the children. */
export function Loaded<T>({ load, children }: { load: Load<T>; children: (data: T, reload: () => void) => ReactNode }) {
  if (load.state === 'loading') return <p aria-live="polite">{m.loading()}</p>;
  if (load.state === 'failed')
    return (
      <p role="alert" className="form-error">
        {m.admin_load_failed()}
      </p>
    );
  return <>{children(load.data, load.reload)}</>;
}

/** Cursor pages appended in order; `reset` starts again from the first page. */
export function usePaged<P extends { items: readonly unknown[] }>(
  path: string,
  schema: z.ZodType<P>,
  next: (page: P) => string | null,
  param: string,
) {
  const [items, setItems] = useState<P['items'][number][]>([]);
  const [after, setAfter] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [round, setRound] = useState(0);
  const join = path.includes('?') ? '&' : '?';
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` is the reset trigger; the callbacks are constants
  useEffect(() => {
    let live = true;
    setState('loading');
    getJson(path, schema).then(
      (p) => {
        if (!live) return;
        setItems([...p.items]);
        setAfter(next(p));
        setState('ready');
      },
      () => live && setState('failed'),
    );
    return () => {
      live = false;
    };
  }, [path, round]);
  const more = async () => {
    if (after === null) return;
    try {
      const p = await getJson(`${path}${join}${param}=${encodeURIComponent(after)}`, schema);
      setItems((old) => [...old, ...p.items]);
      setAfter(next(p));
    } catch {
      setState('failed');
    }
  };
  return { items, state, hasMore: after !== null, more, reset: () => setRound((n) => n + 1) };
}

export type PagedState = Pick<ReturnType<typeof usePaged>, 'items' | 'state' | 'hasMore' | 'more'>;

export function Paged({ paged, empty, children }: { paged: PagedState; empty: string; children: ReactNode }) {
  if (paged.state === 'loading' && paged.items.length === 0) return <p aria-live="polite">{m.loading()}</p>;
  if (paged.state === 'failed')
    return (
      <p role="alert" className="form-error">
        {m.admin_load_failed()}
      </p>
    );
  return (
    <>
      {paged.items.length === 0 ? <p>{empty}</p> : children}
      {paged.hasMore ? (
        <p>
          <button type="button" className="button" onClick={() => void paged.more()}>
            {m.admin_more()}
          </button>
        </p>
      ) : null}
    </>
  );
}

export function Select({
  label,
  error,
  children,
  ...rest
}: { label: string; error?: string | undefined; children: ReactNode } & Omit<
  SelectHTMLAttributes<HTMLSelectElement>,
  'id' | 'aria-invalid'
>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} {...rest} aria-invalid={error === undefined ? undefined : true}>
        {children}
      </select>
      {error === undefined ? null : <p className="field__error">{error}</p>}
    </div>
  );
}

export function TextArea({
  label,
  error,
  ...rest
}: { label: string; error?: string | undefined } & Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'id' | 'aria-invalid'
>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea id={id} {...rest} aria-invalid={error === undefined ? undefined : true} />
      {error === undefined ? null : <p className="field__error">{error}</p>}
    </div>
  );
}

export type GroundState = { kind: GroundKind; ref: string; facts: string };
export const emptyGround = (): GroundState => ({ kind: 'terms', ref: GROUNDS.terms[0], facts: '' });

/** The ground and the facts of an action that carries a statement of reasons. */
export function GroundFields({
  value,
  onChange,
  errors,
}: {
  value: GroundState;
  onChange: (next: GroundState) => void;
  errors: Record<string, string>;
}) {
  return (
    <>
      <Select
        label={m.admin_ground_kind()}
        value={value.kind}
        error={errors.ground_kind}
        onChange={(e) => {
          const kind = e.target.value === 'law' ? 'law' : 'terms';
          onChange({ ...value, kind, ref: GROUNDS[kind][0] });
        }}
      >
        {GROUND_KINDS.map((k) => (
          <option key={k} value={k}>
            {KIND[k]()}
          </option>
        ))}
      </Select>
      <Select
        label={m.admin_ground()}
        value={value.ref}
        error={errors.ground_ref}
        onChange={(e) => onChange({ ...value, ref: e.target.value })}
      >
        {GROUNDS[value.kind].map((g) => (
          <option key={g} value={g}>
            {groundText(g)}
          </option>
        ))}
      </Select>
      <TextArea
        label={m.admin_facts()}
        rows={4}
        maxLength={2000}
        required
        value={value.facts}
        error={errors.facts}
        onChange={(e) => onChange({ ...value, facts: e.target.value })}
      />
    </>
  );
}

/** The ground fields of an action request, for the types that carry a statement of reasons. */
export const groundOf = (g: GroundState) => ({
  ground_kind: g.kind,
  ground_ref: g.ref,
  facts: g.facts,
});
