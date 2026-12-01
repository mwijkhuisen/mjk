import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Logo } from '../src/components/brand/Logo.tsx';

// P3e criterion 5: the logo's accessible name follows MJK_BRAND_NAME. That Logo.tsx itself holds no brand
// name is test/brand-names.test.ts's job (it scans every tracked file under apps/).
describe('Logo', () => {
  it.each(['Alfa', 'Bravo'])('shows the given brand %s as its name and hides the symbol', (brand) => {
    const html = renderToStaticMarkup(<Logo brand={brand} />);
    expect(html).toContain(`<span class="logo__name">${brand}</span>`);
    expect(html).toContain('<svg class="logo__symbol" viewBox="0 0 100 100" aria-hidden="true" focusable="false">');
    expect(html).not.toMatch(/<title|aria-label|role=|style=/);
  });
});
