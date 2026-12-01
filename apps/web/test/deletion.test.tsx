import type { MeUser } from '@mjk/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DeletionSection } from '../src/components/account/DeletionSection.tsx';
import { setLocale } from '../src/paraglide/runtime.js';

// P3d WP3: the account's deletion section as the server would render it: the choice (everything goes by default),
// what stays, and a button for the code. The warning belongs to "keep" and the code field to the second step.

const render = (locale: 'nl' | 'en') => {
  setLocale(locale, { reload: false });
  return renderToStaticMarkup(<DeletionSection user={{ email: 'a@example.org' } as MeUser} onDeleted={() => {}} />);
};

describe('DeletionSection', () => {
  it('offers both choices with "delete everything" checked, and no warning or code field yet', () => {
    const nl = render('nl');
    expect(nl).toContain('Account verwijderen');
    expect(nl.match(/type="radio"/g)).toHaveLength(2);
    expect(nl).toMatch(/name="choice" checked=""/);
    expect(nl).toContain('Dit kan niet ongedaan worden gemaakt.');
    expect(nl).toContain('Dit blijft bewaard');
    expect(nl).not.toContain('kan nog laten zien wie hem schreef');
    expect(nl).not.toContain('name="code"');
    expect(nl).not.toContain(' style=');
  });

  it('is in English too', () => {
    expect(render('en')).toContain('Delete account');
  });
});
