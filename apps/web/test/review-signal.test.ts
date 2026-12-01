import { describe, expect, it } from 'vitest';
import { currentSignal, openAsked, openReview, resetSignal } from '../src/components/reviews/signal.ts';

// PR 82 review M2: the store outlives a museum page, so a "Geef een beoordeling" on one page must not open the form
// of the slot on the next. A slot notes `open` when it mounts and acts only on a request made after that.

describe('the review signal: open requests per mounted slot', () => {
  it('ignores a request made before the slot mounted, and acts on one made after', () => {
    openReview(); // on the first museum page
    resetSignal(); // its slot unmounts
    const mark = currentSignal().open; // the next page's slot mounts
    expect(openAsked(currentSignal().open, mark)).toBe(false);
    openReview(); // asked on this page
    expect(openAsked(currentSignal().open, mark)).toBe(true);
  });
});
