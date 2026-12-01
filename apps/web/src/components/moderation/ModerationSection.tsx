import { MeModeration, type Statement } from '@mjk/contracts';
import { formatDay } from '../../lib/format.ts';
import { type Locale, pathOf } from '../../lib/routes.ts';
import { m } from '../../paraglide/messages.js';
import { LoadFailed, useJson } from '../passport/MemberPage.tsx';
import { groundText, KIND, TARGET, TYPE } from './labels.ts';

// "Besluiten over jouw inhoud" on the account page (P3c, DSA art. 17): the statements of reasons the member has
// received. It describes what the site did and why, in fixed words; the facts are the moderator's text and stay ONE
// text node. No article or law is cited (owner, Q13). The section is absent while there is nothing to show.

export function StatementView({ statement: s, locale }: { statement: Statement; locale: Locale }) {
  return (
    <article className="stack">
      <h3>{formatDay(s.created_at, locale)}</h3>
      <dl className="stack">
        <div>
          <dt>{m.mod_action()}</dt>
          <dd>{m.mod_action_line({ type: TYPE[s.type](), target: TARGET[s.target_kind]() })}</dd>
        </div>
        <div>
          <dt>{m.mod_ground()}</dt>
          <dd>{m.mod_ground_line({ kind: KIND[s.ground_kind](), ground: groundText(s.ground_ref) })}</dd>
        </div>
        {s.facts === null ? null : (
          <div>
            <dt>{m.mod_facts()}</dt>
            <dd className="review-body" dir="auto">
              {s.facts}
            </dd>
          </div>
        )}
      </dl>
      {s.until === null ? null : <p>{m.mod_until({ date: formatDay(s.until, locale) })}</p>}
      <p>{s.automated ? m.mod_automated() : m.mod_not_automated()}</p>
      {s.appeal === null ? null : (
        <p>
          {m.mod_appeal_until({ date: formatDay(s.appeal.until, locale) })}{' '}
          {/* A plain link: the in-place router drops the fragment, which is where the reference travels. */}
          <a href={`${pathOf({ page: 'appeal', locale })}#${s.appeal.reference}`}>{m.mod_appeal_link()}</a>
        </p>
      )}
      <p className="muted">{m.mod_court()}</p>
    </article>
  );
}

export function ModerationSection({ locale }: { locale: Locale }) {
  const { data, failed, reload } = useJson('/api/v1/me/moderation', MeModeration);
  if (failed) {
    return (
      <section className="stack" aria-labelledby="account-moderation">
        <h2 id="account-moderation">{m.mod_h()}</h2>
        <LoadFailed onRetry={reload} />
      </section>
    );
  }
  if (data === undefined || data.items.length === 0) return null;
  return (
    <section className="stack" aria-labelledby="account-moderation">
      <h2 id="account-moderation">{m.mod_h()}</h2>
      <p>{m.mod_intro()}</p>
      {data.items.map((s) => (
        <StatementView key={s.id} statement={s} locale={locale} />
      ))}
    </section>
  );
}
