# ADR-0019: A self-hosted typeface

- **Status:** Proposed (P3e, #65; the owner approves it in the PR)
- **Date:** 2026-12-01
- **Source:** `docs/design/HANDOFF.md` §1 and §4, `docs/design/TOKENS.md` (the design handoff, #64)
- **Amends:** A§15.5, whose line "No font or icon files: the system font stack" this replaces for the font. Icons stay inline SVG components.

## Context

- The redesign (HANDOFF §1) sets the type in Atkinson Hyperlegible Next, a variable sans (weights 200 to 800) drawn by the Braille Institute for readers with low vision. It is under the SIL Open Font License 1.1, which allows bundling and serving the files with the site.
- Until now the site used the system font stack, so it served no font file. The CSP already holds `font-src 'self'` on both hosts (A§15.6).
- The browser makes no third-party request (invariant 4): a font service such as Google Fonts is ruled out, and so is any `@import` of a remote stylesheet.
- Only upright files are drawn. Without an italic file a browser slants `em` and `cite` itself.

## Decision

- **Two files, self-hosted:** `apps/web/src/assets/fonts/atkinson-hyperlegible-next-latin-wght.woff2` (34 KB) and `…-latin-ext-wght.woff2` (19 KB), each a variable font for weights 200 to 800, with `OFL.txt` beside them. `styles.css` declares one `@font-face` per file with its `unicode-range` (a Dutch or English page loads only the latin file), `font-weight: 200 800` and `font-display: swap`, so text shows at once in the fallback stack and swaps when the file arrives.
- **Origin and hashes:** Atkinson Hyperlegible Next version 2.001 (the files' `name` table), upstream `github.com/googlefonts/atkinson-hyperlegible-next`; the exact upstream subset files are not confirmed, so the bytes are as received in #64. sha256 `18b2a1a39a2fa298b0ba5390aca68462669826c90925656f1c1f6796e0e1bbaf` (latin) and `7dae0c6c66af1aec82e096186aeb1f0e6fa36ab8061ed65422f2b7daf4dd93f3` (latin-ext), also in `apps/web/src/assets/fonts/SHA256SUMS`, which `apps/web/test/fonts.test.ts` recomputes: a change to the bytes fails until both are updated.
- **Served like every other asset:** Vite resolves the two `url()`s in `styles.css` and writes the files as hashed names under `/assets/`, which Caddy already serves with the immutable `Cache-Control` (A§17.2). No `deploy/` change, no preload, no new CSP source.
- **The fallback** is today's system stack, behind the new family in `--font-sans`.
- **No italic:** `font-synthesis-style: none` on `html`, and `em`, `i`, `cite`, `dfn`, `var`, `address` are upright; emphasis is bold (`TOKENS.md`).
- **Guarded by tests:** `build.test.ts` fails unless the client CSS references exactly these two hashed `woff2` files and no other `url()`; the e2e guard in `fixtures.ts` sees the fonts load with no CSP report.

## Consequences

- About 34 KB more on a first visit (53 KB for a page with characters of both ranges); later pages take the files from the cache.
- The first paint may show the fallback stack for a moment, then swap (a small layout shift, accepted for readable text).
- A weight or a script beyond Latin and Latin Extended needs a new file and an update of this ADR and of `build.test.ts`.
- The licence text ships with the source (`OFL.txt`); the font name is not reserved under OFL 1.1, so the files are served unmodified.

## Alternatives rejected

- **Keep the system stack:** no file, but every platform draws the site in another face, and the design's legibility and weights are lost.
- **A font service (Google Fonts, Bunny Fonts):** a third-party request from every page (invariant 4, A§1 principle 5).
- **Static files per weight, or an italic file:** more bytes for weights and a style the design does not use.
- **Inline the fonts as `data:` URLs in the CSS:** the build test forbids `data:` outside MapLibre's icons (A§15.6), and it would defeat caching of the CSS and the fonts apart.
