import { useConfig } from '../../lib/config.ts';

/** The contact address as a `mailto:` link; the address comes from the config as plain text (React escapes it). */
export function Mail() {
  const { contactEmail } = useConfig();
  return <a href={`mailto:${contactEmail}`}>{contactEmail}</a>;
}
