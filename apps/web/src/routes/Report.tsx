import { parseReportItem } from '@mjk/contracts';
import { Mail } from '../components/moderation/Mail.tsx';
import { ReportForm } from '../components/moderation/ReportForm.tsx';
import { Link } from '../lib/router.tsx';
import { pathOf, type Route } from '../lib/routes.ts';
import { m } from '../paraglide/messages.js';

// The report page (P3c, DSA art. 16): `/melden?item=<kind>:<id>`, reached through the report link beside the
// content. Without a well-formed item there is nothing to report, so no form: the page says where the link is.

export function Report({ route }: { route: Extract<Route, { page: 'report' }> }) {
  const { locale } = route;
  const target = parseReportItem(route.item);
  return (
    <div className="stack">
      <h1>{m.report_h()}</h1>
      {target === null ? (
        <p>
          {m.report_no_item()} <Mail />
        </p>
      ) : (
        <>
          <p>{m.report_intro()}</p>
          <p>
            {target.target_kind === 'review' ? (
              <>
                {m.report_target_review()}{' '}
                <Link href={pathOf({ page: 'review', locale, id: target.target_id })}>
                  {m.report_target_review_link()}
                </Link>
              </>
            ) : target.target_kind === 'media' ? (
              m.report_target_media()
            ) : (
              m.report_target_profile({ handle: target.target_id })
            )}
          </p>
          <ReportForm locale={locale} target={target} />
        </>
      )}
    </div>
  );
}
