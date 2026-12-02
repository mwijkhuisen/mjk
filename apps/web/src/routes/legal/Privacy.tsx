import { RETENTION, type RetentionId } from '@mjk/contracts';
import { Mail } from '../../components/moderation/Mail.tsx';
import { useConfig } from '../../lib/config.ts';
import { m } from '../../paraglide/messages.js';
import { Contents, LEGAL_DATE, Section } from './Section.tsx';

// A§13: the privacy statement. The retention rows read their numbers from RETENTION, the one source the purges
// use. Every message is chosen by name (never a computed key), so the bundler keeps only what is used.

type Row = { label: () => string; kept: (n: number) => string; after: () => string };

const ROWS: Record<RetentionId, Row> = {
  sessions: { label: m.retention_sessions_label, kept: m.retention_sessions_kept, after: m.retention_sessions_then },
  email_codes: {
    label: m.retention_email_codes_label,
    kept: (n) => m.retention_email_codes_kept({ n }),
    after: m.retention_then_deleted,
  },
  rate_limit: {
    label: m.retention_rate_limit_label,
    kept: (n) => m.retention_rate_limit_kept({ n }),
    after: m.retention_then_deleted,
  },
  content_ip_log: {
    label: m.retention_content_ip_log_label,
    kept: (n) => m.retention_content_ip_log_kept({ n }),
    after: m.retention_then_deleted,
  },
  notices_actions: {
    label: m.retention_notices_actions_label,
    kept: (n) => m.retention_notices_actions_kept({ n }),
    after: m.retention_then_deleted,
  },
  removed_photos: {
    label: m.retention_removed_photos_label,
    kept: m.retention_removed_photos_kept,
    after: m.retention_then_none,
  },
  audit_log: {
    label: m.retention_audit_log_label,
    kept: (n) => m.retention_audit_log_kept({ n }),
    after: m.retention_then_deleted,
  },
  jobs: { label: m.retention_jobs_label, kept: (n) => m.retention_jobs_kept({ n }), after: m.retention_then_deleted },
  uploads: {
    label: m.retention_uploads_label,
    kept: (n) => m.retention_uploads_kept({ n }),
    after: m.retention_then_deleted,
  },
  unattached_photos: {
    label: m.retention_unattached_photos_label,
    kept: (n) => m.retention_unattached_photos_kept({ n }),
    after: m.retention_then_deleted,
  },
  visit_import: {
    label: m.retention_visit_import_label,
    kept: (n) => m.retention_visit_import_kept({ n }),
    after: m.retention_then_deleted,
  },
  data_export: {
    label: m.retention_data_export_label,
    kept: (n) => m.retention_data_export_kept({ n }),
    after: m.retention_then_deleted,
  },
  invite: {
    label: m.retention_invite_label,
    kept: (n) => m.retention_invite_kept({ n }),
    after: m.retention_then_deleted,
  },
  museum_change_reporter: {
    label: m.retention_museum_change_reporter_label,
    kept: (n) => m.retention_museum_change_reporter_kept({ n }),
    after: m.retention_museum_change_reporter_then,
  },
  reserved_handles: {
    label: m.retention_reserved_handles_label,
    kept: (n) => m.retention_reserved_handles_kept({ n }),
    after: m.retention_reserved_handles_then,
  },
  review_revisions: {
    label: m.retention_review_revisions_label,
    kept: m.retention_review_revisions_kept,
    after: m.retention_review_revisions_then,
  },
  blocked_hash: {
    label: m.retention_blocked_hash_label,
    kept: m.retention_blocked_hash_kept,
    after: m.retention_then_none,
  },
  backups: {
    label: m.retention_backups_label,
    kept: (n) => m.retention_backups_kept({ n }),
    after: m.retention_backups_then,
  },
  accounts: { label: m.retention_accounts_label, kept: m.retention_accounts_kept, after: m.retention_accounts_then },
};

const AP = 'https://www.autoriteitpersoonsgegevens.nl';

const SECTIONS = [
  ['controller', m.privacy_h_controller],
  ['purposes', m.privacy_h_purposes],
  ['recipients', m.privacy_h_recipients],
  ['transfers', m.privacy_h_transfers],
  ['retention', m.privacy_h_retention],
  ['rights', m.privacy_h_rights],
  ['deletion', m.privacy_h_deletion],
  ['lost-mailbox', m.privacy_h_lost],
  ['complaint', m.privacy_h_complaint],
  ['cookies', m.privacy_h_cookies],
  ['age', m.privacy_h_age],
  ['changes', m.privacy_h_changes],
] as const;

const titleOf = (id: string) => SECTIONS.find(([i]) => i === id)?.[1]() ?? id;

export function Privacy() {
  const { controller } = useConfig();
  return (
    <>
      <h1>{m.page_privacy()}</h1>
      <p className="muted">{m.legal_concept()}</p>
      <Contents sections={SECTIONS} />
      <p>{m.privacy_intro()}</p>
      <Section id="controller" title={titleOf('controller')}>
        <p>{m.privacy_controller({ controller })}</p>
        <p>
          {m.privacy_controller_mail()} <Mail />. {m.privacy_controller_answer()}
        </p>
        <p>{m.footer_not_affiliated()}</p>
      </Section>
      <Section id="purposes" title={titleOf('purposes')}>
        <ul>
          <li>{m.privacy_p_account()}</li>
          <li>{m.privacy_p_passport()}</li>
          <li>{m.privacy_p_security()}</li>
          <li>{m.privacy_p_ip()}</li>
          <li>{m.privacy_p_moderation()}</li>
          <li>{m.privacy_p_mail()}</li>
          <li>{m.privacy_p_photos()}</li>
        </ul>
      </Section>
      <Section id="recipients" title={titleOf('recipients')}>
        <p>{m.privacy_recipients_cloudflare()}</p>
        <p>{m.privacy_recipients_lettermint()}</p>
        <p>{m.privacy_recipients_own()}</p>
      </Section>
      <Section id="transfers" title={titleOf('transfers')}>
        <p>{m.privacy_transfers()}</p>
      </Section>
      <Section id="retention" title={titleOf('retention')}>
        <p>{m.privacy_retention_intro()}</p>
        <table>
          <thead>
            <tr>
              <th scope="col">{m.privacy_col_data()}</th>
              <th scope="col">{m.privacy_col_kept()}</th>
              <th scope="col">{m.privacy_col_then()}</th>
            </tr>
          </thead>
          <tbody>
            {(Object.keys(RETENTION) as RetentionId[]).map((id) => (
              <tr key={id} id={`retention-${id}`}>
                <th scope="row">{ROWS[id].label()}</th>
                <td>{ROWS[id].kept(RETENTION[id].period?.n ?? 0)}</td>
                <td>{ROWS[id].after()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section id="rights" title={titleOf('rights')}>
        <p>{m.privacy_rights_access()}</p>
        <p>{m.privacy_rights_rectify()}</p>
        <p>{m.privacy_rights_erase()}</p>
        <p>{m.privacy_rights_object()}</p>
      </Section>
      <Section id="deletion" title={titleOf('deletion')}>
        <p>{m.privacy_deletion_how()}</p>
        <p>{m.privacy_deletion_kept()}</p>
        <p>{m.privacy_deletion_final()}</p>
      </Section>
      <Section id="lost-mailbox" title={titleOf('lost-mailbox')}>
        <p>{m.privacy_lost()}</p>
      </Section>
      <Section id="complaint" title={titleOf('complaint')}>
        <p>
          {m.privacy_complaint()} <a href={AP}>{AP}</a>
        </p>
      </Section>
      <Section id="cookies" title={titleOf('cookies')}>
        <p>{m.privacy_cookies_cookie()}</p>
        <p>{m.privacy_cookies_storage()}</p>
        <p>{m.privacy_cookies_none()}</p>
      </Section>
      <Section id="age" title={titleOf('age')}>
        <p>{m.privacy_age()}</p>
      </Section>
      <Section id="changes" title={titleOf('changes')}>
        <p>{m.privacy_changes()}</p>
      </Section>
      <p className="muted">{m.legal_version({ date: LEGAL_DATE })}</p>
    </>
  );
}
