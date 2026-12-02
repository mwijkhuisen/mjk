import type { ReactNode } from 'react';
import { m } from '../../paraglide/messages.js';

/** One legal section: a stable English anchor, the same in both languages, and its `<h2>`. */
export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`h-${id}`}>
      <h2 id={`h-${id}`}>{title}</h2>
      {children}
    </section>
  );
}

/** The contents list of a legal page: one link per section, from the same table the sections take their titles from. */
export function Contents({ sections }: { sections: readonly (readonly [string, () => string])[] }) {
  return (
    <nav aria-label={m.legal_contents()} className="legal-contents">
      <ul>
        {sections.map(([id, title]) => (
          <li key={id}>
            <a href={`#${id}`}>{title()}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export const LEGAL_DATE = '2026-12-02';
