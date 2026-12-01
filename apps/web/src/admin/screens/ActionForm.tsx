import { type ActionTarget, SOR_TYPES } from '@mjk/contracts';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/auth/fields.tsx';
import { TARGET } from '../../components/moderation/labels.ts';
import { m } from '../../paraglide/messages.js';
import { ACTION_LABEL, ErrorLine, emptyGround, GroundFields, groundOf, Select, useDo } from './lib.tsx';

// One moderation action: what to do (type and target), and for the types that carry a statement of reasons the
// ground and the facts (DSA art. 17). `submit` sends it, by `POST /api/admin/actions` or inside a notice's decision.

export type ActionType = 'reject' | 'remove' | 'restrict' | 'restore' | 'ban' | 'unban';
export type ActionBody = {
  target_kind: ActionTarget;
  target_id: string;
  type: ActionType;
  ground_kind?: 'law' | 'terms';
  ground_ref?: string;
  facts?: string;
  until?: string;
};
export type ActionOption = { target_kind: ActionTarget; target_id: string; type: ActionType };

const carriesReasons = (type: ActionType): boolean => (SOR_TYPES as readonly string[]).includes(type);

export function ActionForm({
  options,
  submit,
  onDone,
}: {
  options: readonly ActionOption[];
  submit: (body: ActionBody) => Promise<void>;
  onDone: () => void;
}) {
  const [pick, setPick] = useState(0);
  const [ground, setGround] = useState(emptyGround());
  const [until, setUntil] = useState('');
  const { busy, fail, run } = useDo();
  const option = options[pick] ?? options[0];
  if (option === undefined) return null;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const body: ActionBody = { ...option, ...(carriesReasons(option.type) ? groundOf(ground) : {}) };
    if (option.type === 'ban' && until !== '') body.until = new Date(`${until}T23:59:59Z`).toISOString();
    void run(() => submit(body)).then((ok) => ok && onDone());
  };
  return (
    <form method="post" className="stack" onSubmit={onSubmit}>
      <Select label={m.admin_action()} value={String(pick)} onChange={(e) => setPick(Number(e.target.value))}>
        {options.map((o, i) => (
          <option key={`${o.target_kind}-${o.type}`} value={String(i)}>
            {m.mod_action_line({ type: ACTION_LABEL[o.type](), target: TARGET[o.target_kind]() })}
          </option>
        ))}
      </Select>
      {carriesReasons(option.type) ? (
        <GroundFields value={ground} onChange={setGround} errors={fail?.fields ?? {}} />
      ) : null}
      {option.type === 'ban' ? (
        <Field
          type="date"
          label={m.admin_ban_until()}
          hint={m.admin_ban_until_hint()}
          value={until}
          error={fail?.fields.until}
          onChange={(e) => setUntil(e.target.value)}
        />
      ) : null}
      <ErrorLine fail={fail} />
      <p>
        <button type="submit" className="button" disabled={busy}>
          {m.admin_do_action()}
        </button>
      </p>
    </form>
  );
}
