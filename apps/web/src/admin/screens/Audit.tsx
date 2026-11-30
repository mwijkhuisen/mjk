import { type AdminAuditItem, AdminAuditList } from '@mjk/contracts';
import { m } from '../../paraglide/messages.js';
import type { ScreenProps } from './index.ts';
import { Paged, usePaged, when } from './lib.tsx';

// The audit log (E5; admins): newest first, older pages by `before`. The detail is shown as text, key = value.

const detailText = (detail: AdminAuditItem['detail']): string =>
  Object.entries(detail)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(', ');

export function AuditRow({ item }: { item: AdminAuditItem }) {
  return (
    <li>
      {when(item.at)} · {item.actor_handle ?? item.actor_kind} · {item.action}
      {item.target_kind === null ? '' : ` · ${item.target_kind}${item.target_id === null ? '' : `:${item.target_id}`}`}
      {Object.keys(item.detail).length === 0 ? '' : ` · ${detailText(item.detail)}`}
    </li>
  );
}

export function AuditScreen(_: ScreenProps) {
  const paged = usePaged('/api/admin/audit', AdminAuditList, (p) => p.next_before, 'before');
  return (
    <>
      <h1>{m.admin_nav_audit()}</h1>
      <Paged paged={paged} empty={m.admin_audit_empty()}>
        <ul className="stack">
          {paged.items.map((item) => (
            <AuditRow key={item.id} item={item} />
          ))}
        </ul>
      </Paged>
    </>
  );
}
