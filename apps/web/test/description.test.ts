import { describe, expect, it } from 'vitest';
import { repeatsPlace } from '../src/components/museum/description.ts';

// The Q3 rule: the shapes of the recorded Wikidata descriptions that only repeat the place, and two that stay.
const NAMES = [
  'Den Haag',
  "'s-Gravenhage",
  'Leiden',
  'Amsterdam',
  'Fryslân',
  'Friesland',
  'Zuid-Holland',
  'South Holland',
];

describe('repeatsPlace', () => {
  it.each<[string, string | null, boolean]>([
    ['the place with "museum in"', 'museum in Amsterdam', true],
    ['a trailing country', 'museum in Den Haag, Nederland', true],
    ['an English country', 'museum in Leiden, Netherlands', true],
    ['a trailing province in brackets', 'museum in Leiden (Zuid-Holland)', true],
    ['an accent and a capital', 'Museum in Fryslân', true],
    ['no accent against an accent', 'museum in Fryslan', true],
    ['the province in the other language', 'museum in Friesland', true],
    ['"museum" without "in"', 'Museum Leiden', true],
    ['a bare place', 'Leiden', true],
    ['more words after the place', 'museum in Den Haag over communicatie', false],
    ['a kind before "museum"', 'kunstmuseum in Utrecht', false],
    ['another place', 'museum in Haarlem', false],
    ['a null description', null, false],
    ['an empty one', '', false],
    ['only "museum"', 'museum', false],
  ])('%s', (_name, description, dropped) => {
    expect(repeatsPlace(description, NAMES)).toBe(dropped);
  });

  it('skips a null name and compares nothing to an empty list', () => {
    expect(repeatsPlace('museum in Leiden', [null, 'Leiden'])).toBe(true);
    expect(repeatsPlace('museum in Leiden', [null])).toBe(false);
    expect(repeatsPlace('museum in Leiden', [])).toBe(false);
  });
});
