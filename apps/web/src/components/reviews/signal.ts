import { useSyncExternalStore } from 'react';

// The one thing VisitActions and MyReviewSlot share on a museum page (P3a, P3g): a visit was just logged (`visitId`,
// which the review form preselects), a count of visit changes (`visits`: a POST or a PATCH, so the slot fetches its
// visit list again), whether the member already has a review here (`hasReview`, so the panel's button hides) and a
// request to open the review form (`open`). Client only: the server snapshot is the empty state, like useMarks.
// ponytail: one module-level store, one museum page at a time; a page change resets it through MyReviewSlot.

type State = { visitId: string | null; visits: number; hasReview: boolean; open: number };
let state: State = { visitId: null, visits: 0, hasReview: false, open: 0 };
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => {
  state = { ...state, ...next };
  for (const l of listeners) l();
};

export const offerReview = (visitId: string) => set({ visitId, visits: state.visits + 1 });
/** A visit's date or note changed: the review form's visit picker lists the new date. */
export const visitChanged = () => set({ visits: state.visits + 1 });
/** "Niet nu": the panel closes, so the slot's own "Beoordeel" button is the way to a review again. */
export const dismissVisit = () => set({ visitId: null });
export const openReview = () => set({ open: state.open + 1 });
export const setHasReview = (hasReview: boolean) => set({ hasReview });
export const resetSignal = () => set({ visitId: null, hasReview: false });
/** The store as it is now, outside a render: a slot notes `open` when it mounts. */
export const currentSignal = (): State => state;
/**
 * Whether the form was asked for since the slot mounted. `open` only grows, so a request made on an earlier museum
 * page (the page remounts per path, App's `Boundary key`) is below the slot's mark and never opens its form.
 */
export const openAsked = (open: number, mark: number): boolean => open > mark;

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const empty: State = { visitId: null, visits: 0, hasReview: false, open: 0 };
export const useReviewSignal = (): State => useSyncExternalStore(subscribe, currentSignal, () => empty);

const ZONE = 'Europe/Amsterdam';
/** `closed_on` on or before today in the Netherlands: no new review, no edit (A§11). */
export const isClosed = (closedOn: string | null): boolean =>
  closedOn !== null && closedOn <= new Date().toLocaleDateString('sv', { timeZone: ZONE });
