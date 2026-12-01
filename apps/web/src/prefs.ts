// A classic script (no import, no export): the one thing that must run before the first paint. It reads exactly
// two `localStorage` keys, both written by lib/member.ts, and sets an attribute on <html> for each, which the CSS
// reads: the ratings-fold flag (`mjk-hide-ratings`: this browser's member has "hide ratings until I've visited" on,
// `data-hide-ratings`) and the signed-in hint (`mjk-member`, `data-member`: the header shows "Mijn account" instead
// of "Inloggen" and a visitor's reserved slots collapse). No new key. No inline script, no cookie, no personal HTML:
// the document is the same for everyone (A§15.1, A§15.6).
try {
  if (localStorage.getItem('mjk-hide-ratings') === '1') document.documentElement.setAttribute('data-hide-ratings', '');
  if (localStorage.getItem('mjk-member') === '1') document.documentElement.setAttribute('data-member', '');
} catch {}
