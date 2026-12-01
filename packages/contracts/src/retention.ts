// The one source of the retention periods (A§13.2): the worker's purges read the periods, /privacy renders the
// table. One entry per row of A§13.2's table, in its order; `doc` is that row's first cell verbatim
// (test/retention.test.ts fails when the two drift). Plain data: no Node imports, it reaches the browser.

export type RetentionUnit = 'hour' | 'day' | 'month' | 'year';
export type Period = { readonly n: number; readonly unit: RetentionUnit };
export type RetentionMechanism = 'purge' | 'function' | 'cascade' | 'removal' | 'backup' | 'none';

const p = (n: number, unit: RetentionUnit): Period => ({ n, unit });

export const RETENTION = {
  sessions: { doc: 'Sessions', period: null, mechanism: 'purge' },
  email_codes: { doc: 'Email codes', period: p(24, 'hour'), mechanism: 'purge' },
  rate_limit: {
    doc: '`rate_limit` windows (emails, IP prefixes, site-wide counts)',
    period: p(24, 'hour'),
    mechanism: 'purge',
  },
  content_ip_log: { doc: '`content_ip_log` (full IP)', period: p(30, 'day'), mechanism: 'purge' },
  notices_actions: {
    doc: "Notices, moderation actions, and the text of removed reviews and comments (in `moderation_action.removed_text`, P3c: `facts` is the moderator's own statement)",
    period: p(3, 'year'),
    mechanism: 'purge',
  },
  removed_photos: { doc: 'Removed photos', period: null, mechanism: 'removal' },
  audit_log: { doc: '`audit_log`', period: p(3, 'year'), mechanism: 'function' },
  jobs: { doc: 'Job rows', period: p(30, 'day'), mechanism: 'purge' },
  uploads: { doc: 'Unfinished uploads, quarantine files', period: p(24, 'hour'), mechanism: 'purge' },
  unattached_photos: { doc: 'Photos never attached to a review (P3b)', period: p(7, 'day'), mechanism: 'purge' },
  visit_import: {
    doc: '`visit_import` rows (the parsed rows; the raw file is never stored)',
    period: p(7, 'day'),
    mechanism: 'purge',
  },
  data_export: { doc: 'Export bundles and `data_export` rows', period: p(7, 'day'), mechanism: 'purge' },
  invite: {
    doc: '`invite` rows (the note holds no personal data)',
    period: p(90, 'day'),
    mechanism: 'purge',
  },
  museum_change_reporter: { doc: '`museum_change.reporter_id`', period: p(3, 'year'), mechanism: 'purge' },
  reserved_handles: { doc: 'Reserved handles of deleted accounts', period: p(6, 'month'), mechanism: 'purge' },
  review_revisions: { doc: 'Review revisions', period: null, mechanism: 'cascade' },
  blocked_hash: { doc: '`blocked_hash`', period: null, mechanism: 'none' },
  backups: { doc: 'Deleted accounts in backups', period: p(35, 'day'), mechanism: 'backup' },
  accounts: { doc: 'Accounts', period: null, mechanism: 'none' },
} as const satisfies Record<string, { doc: string; period: Period | null; mechanism: RetentionMechanism }>;

export type RetentionId = keyof typeof RETENTION;

/** A PostgreSQL interval literal: { n: 30, unit: 'day' } is '30 days', n 1 is singular. */
export function pgInterval(period: Period): string {
  return `${period.n} ${period.unit}${period.n === 1 ? '' : 's'}`;
}
