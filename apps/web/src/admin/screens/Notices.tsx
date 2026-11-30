import {
  type AdminAction,
  AdminNoticeDetail,
  AdminNoticeList,
  type AdminNoticeListItem,
  type AdminTarget,
} from '@mjk/contracts';
import { type FormEvent, useState } from 'react';
import { TARGET } from '../../components/moderation/labels.ts';
import { sendJson } from '../../lib/api.ts';
import { m } from '../../paraglide/messages.js';
import { AdminLink } from '../Layout.tsx';
import { adminMediaOrigin, previewUrl } from '../media.ts';
import { type ActionBody, ActionForm, type ActionOption } from './ActionForm.tsx';
import type { ScreenProps } from './index.ts';
import {
  ACTION_LABEL,
  ageText,
  CATEGORY,
  ErrorLine,
  Loaded,
  Paged,
  Select,
  useDo,
  useLoad,
  usePaged,
  when,
} from './lib.tsx';

// Notices (E5, DSA art. 16): the open and the decided list, and one notice with its target as reported, the
// actions on it and the decision forms. The explanation, bodies, names and facts are each one text node.

export function StateTabs({
  value,
  onChange,
}: {
  value: 'open' | 'decided';
  onChange: (v: 'open' | 'decided') => void;
}) {
  return (
    <p className="cluster">
      <button type="button" className="button" aria-pressed={value === 'open'} onClick={() => onChange('open')}>
        {m.admin_state_open()}
      </button>
      <button type="button" className="button" aria-pressed={value === 'decided'} onClick={() => onChange('decided')}>
        {m.admin_state_decided()}
      </button>
    </p>
  );
}

const DECISION = { action_taken: m.admin_decision_action, no_action: m.admin_decision_none } as const;

export function NoticeRow({ item }: { item: AdminNoticeListItem }) {
  return (
    <li>
      <AdminLink to={{ page: 'notice', id: item.id }}>{CATEGORY[item.category]()}</AdminLink>
      {` · ${TARGET[item.target_kind]()} · ${when(item.received_at)} · ${ageText(item.age_s)}`}
      {item.urgent ? ` · ${m.admin_urgent()}` : ''}
      {item.runbook === null ? '' : ` · ${m.admin_runbook({ name: item.runbook })}`}
      {item.decision === null ? '' : ` · ${DECISION[item.decision]()}`}
    </li>
  );
}

export function NoticesScreen(_: ScreenProps) {
  const [state, setState] = useState<'open' | 'decided'>('open');
  const paged = usePaged(`/api/admin/notices?state=${state}`, AdminNoticeList, (p) => p.next_cursor, 'cursor');
  return (
    <>
      <h1>{m.admin_nav_notices()}</h1>
      <StateTabs value={state} onChange={setState} />
      <Paged paged={paged} empty={m.admin_notices_empty()}>
        <ul className="stack">
          {paged.items.map((item) => (
            <NoticeRow key={item.id} item={item} />
          ))}
        </ul>
      </Paged>
    </>
  );
}

/** Text with its own language direction, one text node. */
const Body = ({ children }: { children: string }) => (
  <p className="review-body" dir="auto">
    {children}
  </p>
);

export function TargetView({ target, mediaOrigin }: { target: AdminTarget; mediaOrigin: string }) {
  switch (target.kind) {
    case 'review':
      return (
        <section className="stack">
          <h2>{m.admin_target_review()}</h2>
          <p>
            {target.museum_name} · {target.author_handle ?? m.admin_former_member()} ·{' '}
            {m.admin_rating({ n: String(target.rating) })} ·{' '}
            {target.state === 'removed' ? m.admin_review_removed() : m.admin_review_visible()}
          </p>
          {target.reported_body === null ? null : (
            <>
              <h3>{m.admin_body_reported()}</h3>
              <Body>{target.reported_body}</Body>
            </>
          )}
          {target.edited_after_notice ? <p>{m.admin_edited_after()}</p> : null}
          <h3>{m.admin_body_current()}</h3>
          {target.body === null ? <p className="muted">{m.admin_no_body()}</p> : <Body>{target.body}</Body>}
        </section>
      );
    case 'media': {
      // A photo that waits is shown only through the admin preview (it is not on media.<domain>; its public_key is
      // set from pending_review on); a published one from the media origin, at min(width, 1200): that variant
      // always exists (media/limits.ts variantWidths encodes every planned width below the source, plus the source).
      const src =
        target.state === 'pending_review'
          ? previewUrl(target.id, 1200)
          : target.state === 'approved' && target.public_key !== null && target.width !== null
            ? `${mediaOrigin}/p/${target.public_key}/${Math.min(target.width, 1200)}.webp`
            : null;
      return (
        <section className="stack">
          <h2>{m.admin_target_media()}</h2>
          <p>{m.admin_media_state({ state: target.state })}</p>
          {src === null ? (
            <p className="muted">{m.admin_media_no_image()}</p>
          ) : (
            <img
              src={src}
              alt={m.admin_photo_no_alt()}
              {...(target.width !== null && target.height !== null
                ? { width: target.width, height: target.height }
                : {})}
            />
          )}
        </section>
      );
    }
    case 'profile':
      return (
        <section className="stack">
          <h2>{m.admin_target_profile()}</h2>
          <p>
            {target.display_name ?? target.handle} ({target.handle})
            {target.restricted ? ` · ${m.admin_profile_restricted()}` : ''}
          </p>
        </section>
      );
    case 'gone':
      return (
        <section className="stack">
          <h2>{m.admin_target_gone_h()}</h2>
          <p>{m.admin_target_gone()}</p>
        </section>
      );
  }
}

export function ActionsList({ actions }: { actions: readonly AdminAction[] }) {
  if (actions.length === 0) return <p className="muted">{m.admin_actions_none()}</p>;
  return (
    <ul className="stack">
      {actions.map((a) => (
        <li key={a.id}>
          <p>
            {m.mod_action_line({ type: ACTION_LABEL[a.type](), target: TARGET[a.target_kind]() })} ·{' '}
            {when(a.created_at)} · {a.actor_handle ?? m.admin_system()}
            {a.affected_handle === null ? '' : ` → ${a.affected_handle}`}
            {a.until === null ? '' : ` · ${m.mod_until({ date: when(a.until) })}`}
          </p>
          {a.facts === null ? null : <Body>{a.facts}</Body>}
        </li>
      ))}
    </ul>
  );
}

/** What each target kind allows now: its own actions and, with a member behind it, a ban or an unban. */
export function optionsFor(target: AdminTarget, targetId: string): ActionOption[] {
  const options: ActionOption[] = [];
  switch (target.kind) {
    case 'review':
      options.push(
        { target_kind: 'review', target_id: targetId, type: 'remove' },
        { target_kind: 'review', target_id: targetId, type: 'restore' },
      );
      break;
    case 'media':
      options.push(
        { target_kind: 'media', target_id: targetId, type: 'reject' },
        { target_kind: 'media', target_id: targetId, type: 'remove' },
      );
      break;
    case 'profile':
      options.push(
        { target_kind: 'profile', target_id: targetId, type: 'restrict' },
        { target_kind: 'profile', target_id: targetId, type: 'restore' },
      );
      break;
    case 'gone':
      return options;
  }
  if (target.user_id !== null)
    options.push(
      { target_kind: 'user', target_id: target.user_id, type: 'ban' },
      { target_kind: 'user', target_id: target.user_id, type: 'unban' },
    );
  return options;
}

type Mode = 'no_action' | 'now' | 'earlier';

export function DecisionForms({ notice, onDone }: { notice: AdminNoticeDetail; onDone: () => void }) {
  const [mode, setMode] = useState<Mode>('no_action');
  const [earlier, setEarlier] = useState(notice.actions[0]?.id ?? '');
  const { busy, fail, run } = useDo();
  const options = optionsFor(notice.target, notice.target_id);
  const path = `/api/admin/notices/${notice.id}/decision`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body = mode === 'earlier' ? { decision: 'action_taken', action_id: earlier } : { decision: 'no_action' };
    void run(() => sendJson('POST', path, body)).then((ok) => ok && onDone());
  };
  return (
    <section className="stack">
      <h2>{m.admin_decide()}</h2>
      <Select label={m.admin_decision()} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
        <option value="no_action">{m.admin_decision_none()}</option>
        {options.length === 0 ? null : <option value="now">{m.admin_decision_now()}</option>}
        {notice.actions.length === 0 ? null : <option value="earlier">{m.admin_decision_earlier()}</option>}
      </Select>
      {mode === 'now' ? (
        <ActionForm
          options={options}
          submit={(body: ActionBody) => sendJson('POST', path, { decision: 'action_taken', action: body })}
          onDone={onDone}
        />
      ) : (
        <form method="post" className="stack" onSubmit={submit}>
          {mode === 'earlier' ? (
            <Select
              label={m.admin_decision_which()}
              value={earlier}
              error={fail?.fields.action_id}
              onChange={(e) => setEarlier(e.target.value)}
            >
              {notice.actions.map((a) => (
                <option key={a.id} value={a.id}>
                  {`${m.mod_action_line({ type: ACTION_LABEL[a.type](), target: TARGET[a.target_kind]() })} · ${when(a.created_at)}`}
                </option>
              ))}
            </Select>
          ) : null}
          <ErrorLine fail={fail} />
          <p>
            <button type="submit" className="button" disabled={busy}>
              {m.admin_decide_submit()}
            </button>
          </p>
        </form>
      )}
    </section>
  );
}

export function NoticeView({
  notice,
  mediaOrigin,
  onDone,
}: {
  notice: AdminNoticeDetail;
  mediaOrigin: string;
  onDone: () => void;
}) {
  return (
    <div className="stack">
      <p>
        {CATEGORY[notice.category]()} · {when(notice.received_at)} · {ageText(notice.age_s)}
        {notice.urgent ? ` · ${m.admin_urgent()}` : ''}
        {notice.runbook === null ? '' : ` · ${m.admin_runbook({ name: notice.runbook })}`}
      </p>
      <h2>{m.admin_explanation()}</h2>
      <Body>{notice.explanation}</Body>
      <p>
        {m.admin_notifier({
          name: notice.notifier_name ?? m.admin_anonymous(),
          email: notice.notifier_email ?? m.admin_no_email(),
        })}
      </p>
      <TargetView target={notice.target} mediaOrigin={mediaOrigin} />
      <section className="stack">
        <h2>{m.admin_actions_h()}</h2>
        <ActionsList actions={notice.actions} />
      </section>
      {notice.decision === null ? (
        <DecisionForms notice={notice} onDone={onDone} />
      ) : (
        <p role="status">
          {DECISION[notice.decision]()}
          {notice.decided_at === null ? '' : ` · ${when(notice.decided_at)}`}
        </p>
      )}
    </div>
  );
}

export function NoticeScreen({ route }: ScreenProps) {
  const id = route.page === 'notice' ? route.id : '';
  const load = useLoad(`/api/admin/notices/${id}`, AdminNoticeDetail);
  return (
    <>
      <h1>{m.admin_h_notice()}</h1>
      <p>
        <AdminLink to={{ page: 'notices' }}>{m.admin_nav_notices()}</AdminLink>
      </p>
      <Loaded load={load}>
        {(notice, reload) => (
          <NoticeView notice={notice} mediaOrigin={adminMediaOrigin(location.hostname)} onDone={reload} />
        )}
      </Loaded>
    </>
  );
}
