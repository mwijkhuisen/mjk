import { useConfig } from '../../lib/config.ts';
import { m } from '../../paraglide/messages.js';
import { IconInfo } from './icons.tsx';

/** The beta line (invite-only sign-up) shared by the sign-in, sign-up and home pages. */
export function BetaNotice() {
  const { brand } = useConfig();
  return (
    <p className="notice beta-notice">
      <IconInfo />
      <span>{m.beta_notice({ brand })}</span>
    </p>
  );
}
