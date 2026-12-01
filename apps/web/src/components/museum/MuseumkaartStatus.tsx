import type { MuseumkaartStatus as Status } from '@mjk/contracts';
import { formatMonth } from '../../lib/format.ts';
import type { Locale } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { IconCard, IconCross, IconQuestion } from '../ui/icons.tsx';

// An icon plus a word, never colour alone (A§15.5). Only "valid" is a pill; the other two are quiet lines.
// Chosen by name, never m[status].
const VIEW = {
  participating: { word: m.mk_participating, Icon: IconCard, className: 'mk-pill' },
  left: { word: m.mk_left, Icon: IconCross, className: 'mk-line mk-line--left' },
  unknown: { word: m.mk_unknown, Icon: IconQuestion, className: 'mk-line mk-line--unknown' },
} as const;

/**
 * `listDate`: the ISO date of the Museumkaart list the status was checked against, when known. `long`: the museum page
 * says why an unknown status is unknown; a list card keeps the short word.
 */
export function MuseumkaartStatus({
  status,
  listDate,
  locale,
  long = false,
}: {
  status: Status;
  listDate?: string | undefined;
  locale: Locale;
  long?: boolean;
}) {
  const { word, Icon, className } = VIEW[status];
  // The long text says the museum was not checked, so no list date follows it.
  const unchecked = long && status === 'unknown';
  return (
    <>
      <span className={className}>
        <Icon /> {unchecked ? m.mk_unknown_long() : word()}
      </span>
      {listDate === undefined || unchecked ? null : (
        <span className="muted"> · {m.mk_list_date({ date: formatMonth(listDate, locale) })}</span>
      )}
    </>
  );
}
