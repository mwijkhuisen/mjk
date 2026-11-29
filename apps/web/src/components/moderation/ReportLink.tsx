import { type ReportTargetKind, reportItem } from '@mjk/contracts';
import { Link } from '../../lib/router.tsx';
import { type Locale, pathOf } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';

// The link to the report form beside public content (P3c, DSA art. 16): a plain link that crawlers do not follow
// (`nofollow`). The visible word is short; the accessible name says what is reported and starts with that word.

const NAME: Record<ReportTargetKind, () => string> = {
  review: m.report_link_review,
  media: m.report_link_photo,
  profile: m.report_link_profile,
};

export function ReportLink({ kind, id, locale }: { kind: ReportTargetKind; id: string; locale: Locale }) {
  return (
    <Link
      href={pathOf({ page: 'report', locale, item: reportItem(kind, id) })}
      rel="nofollow"
      aria-label={NAME[kind]()}
    >
      {m.report_link()}
    </Link>
  );
}
