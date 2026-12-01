import { Mail } from '../../components/moderation/Mail.tsx';
import { useConfig } from '../../lib/config.ts';
import { Link } from '../../lib/router.tsx';
import { type Locale, pathOf } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { LEGAL_DATE, Section } from './Section.tsx';

export function Terms({ locale }: { locale: Locale }) {
  const { controller } = useConfig();
  const report = pathOf({ page: 'report', locale, item: '' });
  const appeal = pathOf({ page: 'appeal', locale });
  return (
    <>
      <h1>{m.page_terms()}</h1>
      <p className="muted">{m.legal_concept()}</p>
      <p>{m.terms_intro()}</p>
      <Section id="about" title={m.terms_h_about()}>
        <p>
          {m.terms_about({ controller })} <Mail />. {m.footer_not_affiliated()}
        </p>
        <p>{m.terms_about_info()}</p>
      </Section>
      <Section id="account" title={m.terms_h_account()}>
        <p>{m.terms_account()}</p>
      </Section>
      <Section id="content" title={m.terms_h_content()}>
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
      <Section id="photos" title={m.terms_h_photos()}>
        <ul>
          <li>{m.terms_photos_1()}</li>
          <li>{m.terms_photos_2()}</li>
          <li>{m.terms_photos_3()}</li>
          <li>{m.terms_photos_4()}</li>
        </ul>
      </Section>
      <Section id="licence" title={m.terms_h_licence()}>
        <p>{m.terms_licence()}</p>
      </Section>
      <Section id="moderation" title={m.terms_h_moderation()}>
        <p>{m.terms_moderation()}</p>
      </Section>
      <Section id="notices" title={m.terms_h_notices()}>
        <p>
          {m.terms_notices_report()} <Link href={report}>{m.page_report()}</Link>.
        </p>
        <p>
          {m.terms_notices_appeal()} <Link href={appeal}>{m.page_appeal()}</Link>.
        </p>
        <p>{m.terms_notices_court()}</p>
      </Section>
      <Section id="consequences" title={m.terms_h_consequences()}>
        <p>{m.terms_consequences()}</p>
      </Section>
      <Section id="changes" title={m.terms_h_changes()}>
        <p>{m.terms_changes()}</p>
      </Section>
      <p className="muted">{m.legal_version({ date: LEGAL_DATE })}</p>
    </>
  );
}
