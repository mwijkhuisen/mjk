import { licenceDeedUrl, licenceShortName } from '@mjk/contracts';
import { useConfig } from '../../lib/config.ts';
import { m } from '../../paraglide/messages.js';
import { Section } from './Section.tsx';

export function About() {
  const { brand } = useConfig();
  const href = licenceDeedUrl('cc-by-4.0');
  const name = licenceShortName('cc-by-4.0');
  return (
    <>
      <h1>{m.page_about({ brand })}</h1>
      <p className="muted">{m.legal_concept()}</p>
      <Section id="what" title={m.about_what_h({ brand })}>
        <p>{m.about_what({ brand })}</p>
        <p>{m.about_hobby()}</p>
      </Section>
      <Section id="not-affiliated" title={m.about_not_affiliated_h()}>
        <p>{m.about_not_affiliated({ brand })}</p>
      </Section>
      <Section id="passport" title={m.passport_how()}>
        <p>{m.about_passport()}</p>
      </Section>
      <Section id="sources" title={m.about_sources_h()}>
        <p>{m.about_sources_intro()}</p>
        <ul>
          <li>{m.about_source_wikidata()}</li>
          <li>{m.about_source_rce()}</li>
          <li>{m.about_source_commons()}</li>
          <li>
            {m.outlines_credit()}
            {href === null || name === null ? null : (
              <>
                {' · '}
                <a href={href} rel="noopener noreferrer">
                  {name}
                </a>
              </>
            )}
          </li>
          <li>{m.about_source_members()}</li>
          <li>{m.about_source_map()}</li>
          <li>{m.about_source_font()}</li>
        </ul>
      </Section>
    </>
  );
}
