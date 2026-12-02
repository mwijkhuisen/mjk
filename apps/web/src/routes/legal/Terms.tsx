import { Mail } from '../../components/moderation/Mail.tsx';
import { useConfig } from '../../lib/config.ts';
import { Link } from '../../lib/router.tsx';
import { type Locale, pathOf } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { Contents, LEGAL_DATE, Section } from './Section.tsx';

const SECTIONS = [
  ['about', m.terms_h_about],
  ['account', m.terms_h_account],
  ['content', m.terms_h_content],
  ['photos', m.terms_h_photos],
  ['licence', m.terms_h_licence],
  ['moderation', m.terms_h_moderation],
  ['notices', m.terms_h_notices],
  ['consequences', m.terms_h_consequences],
  ['changes', m.terms_h_changes],
] as const;

const titleOf = (id: string) => SECTIONS.find(([i]) => i === id)?.[1]() ?? id;

export function Terms({ locale }: { locale: Locale }) {
  const { controller } = useConfig();
  const report = pathOf({ page: 'report', locale, item: '' });
  const appeal = pathOf({ page: 'appeal', locale });
  return (
    <>
      <h1>{m.page_terms()}</h1>
      <p className="muted">{m.legal_concept()}</p>
      <Contents sections={SECTIONS} />
      <p>{m.terms_intro()}</p>
      <Section id="about" title={titleOf('about')}>
        <p>
          {m.terms_about({ controller })} <Mail />. {m.footer_not_affiliated()}
        </p>
        <p>{m.terms_about_info()}</p>
      </Section>
      <Section id="account" title={titleOf('account')}>
        <p>{m.terms_account()}</p>
      </Section>
      <Section id="content" title={titleOf('content')}>
        <p>{m.terms_content_lead()}</p>
        <ul>
          <li>{m.terms_content_1()}</li>
          <li>{m.terms_content_2()}</li>
          <li>{m.terms_content_3()}</li>
          <li>{m.terms_content_4()}</li>
          <li>{m.terms_content_5()}</li>
          <li>{m.terms_content_6()}</li>
        </ul>
      </Section>
      <Section id="photos" title={titleOf('photos')}>
        <ul>
          <li>{m.terms_photos_1()}</li>
          <li>{m.terms_photos_2()}</li>
          <li>{m.terms_photos_3()}</li>
          <li>{m.terms_photos_4()}</li>
        </ul>
      </Section>
      <Section id="licence" title={titleOf('licence')}>
        <p>{m.terms_licence()}</p>
      </Section>
      <Section id="moderation" title={titleOf('moderation')}>
        <p>{m.terms_moderation()}</p>
      </Section>
      <Section id="notices" title={titleOf('notices')}>
        <p>
          {m.terms_notices_report()} <Link href={report}>{m.page_report()}</Link>.
        </p>
        <p>
          {m.terms_notices_appeal()} <Link href={appeal}>{m.page_appeal()}</Link>.
        </p>
        <p>{m.terms_notices_court()}</p>
      </Section>
      <Section id="consequences" title={titleOf('consequences')}>
        <p>{m.terms_consequences()}</p>
      </Section>
      <Section id="changes" title={titleOf('changes')}>
        <p>{m.terms_changes()}</p>
      </Section>
      <p className="muted">{m.legal_version({ date: LEGAL_DATE })}</p>
    </>
  );
}
