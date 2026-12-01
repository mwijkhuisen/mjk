/**
 * The Q3 rule of the museum page: a Wikidata description that only repeats the place ("museum in Den Haag, Nederland",
 * "museum in Leiden (Zuid-Holland)") says nothing the place line does not. Without case, accents, a leading
 * "museum in " or "museum ", a trailing "(…)" and a trailing ", Nederland" it equals a name the page already shows.
 * "museum in Den Haag over communicatie" stays: it says what the museum is.
 */
const bare = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
    .replace(/\([^)]*\)$/, '')
    .trim()
    .replace(/,\s?(nederland|netherlands)$/, '')
    .trim()
    .replace(/^museum (in )?/, '')
    .trim();

/** `names`: the place, the municipality and the province in both languages (a null is skipped). */
export function repeatsPlace(description: string | null, names: readonly (string | null)[]): boolean {
  if (description === null) return false;
  const text = bare(description);
  return text !== '' && names.some((name) => name !== null && bare(name) === text);
}
