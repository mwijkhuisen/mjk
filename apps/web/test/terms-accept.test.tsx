import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TermsAccept } from '../src/components/account/TermsAccept.tsx';

describe('TermsAccept', () => {
  it('links to the terms of its language, offers the accept button and holds no style attribute', () => {
    const nl = renderToStaticMarkup(<TermsAccept locale="nl" onAccepted={() => {}} />);
    expect(nl).toContain('De voorwaarden zijn gewijzigd');
    expect(nl).toContain('href="/voorwaarden"');
    expect(nl).toContain('<button');
    expect(nl).not.toContain('style=');
    expect(renderToStaticMarkup(<TermsAccept locale="en" onAccepted={() => {}} />)).toContain('href="/en/terms"');
  });
});
