import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StarRow, Stars } from '../src/components/reviews/Stars.tsx';
import { setLocale } from '../src/paraglide/runtime.js';

const filled = (out: string) => out.match(/class="star-row__on"/g)?.length ?? 0;

describe('the star row', () => {
  it('clips the partial star: 4.2 is 6.7 wide on the fifth, 3.5 is 12 on the fourth', () => {
    const a = renderToStaticMarkup(<StarRow value={4.2} />);
    expect(a).toContain('<rect x="0" y="0" width="6.7" height="24"></rect>');
    expect(a).toContain('translate(96 0)');
    expect(filled(a)).toBe(5); // four whole and the clipped one
    const b = renderToStaticMarkup(<StarRow value={3.5} />);
    expect(b).toContain('width="12" height="24"');
    expect(b.indexOf('clipPath')).toBeGreaterThan(b.indexOf('translate(72 0)'));
  });

  it('draws whole stars without a clip', () => {
    const five = renderToStaticMarkup(<StarRow value={5} />);
    expect(filled(five)).toBe(5);
    expect(five).not.toContain('clipPath');
    expect(filled(renderToStaticMarkup(<StarRow value={0} />))).toBe(0);
  });

  it('is decorative, takes no style, and two rows never share a clip id', () => {
    const out = renderToStaticMarkup(<StarRow value={4.2} />);
    expect(out).toContain('aria-hidden="true" focusable="false"');
    expect(out).not.toMatch(/style=/);
    const two = renderToStaticMarkup(
      <>
        <StarRow value={4.2} />
        <StarRow value={4.2} />
      </>,
    );
    const ids = [...two.matchAll(/<clipPath id="([^"]+)"/g)].map((x) => x[1]);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('shows the rating as visible text beside it', () => {
    setLocale('nl', { reload: false });
    expect(renderToStaticMarkup(<Stars rating={4} />)).toContain('<span>4 van 5</span>');
    setLocale('en', { reload: false });
    expect(renderToStaticMarkup(<Stars rating={4} />)).toContain('<span>4 out of 5</span>');
    setLocale('nl', { reload: false });
  });
});
