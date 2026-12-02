import type { ReactNode } from 'react';

/** One legal section: a stable English anchor, the same in both languages, and its `<h2>`. */
export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`h-${id}`}>
      <h2 id={`h-${id}`}>{title}</h2>
      {children}
    </section>
  );
}

export const LEGAL_DATE = '2026-12-02';
