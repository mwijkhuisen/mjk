import type { Category } from '@mjk/contracts';
import type { ReactNode } from 'react';

// Drawn from docs/design/assets/categories/*.svg: the same elements and attributes, the ink from the class.
const DRAWINGS = {
  art: (
    <>
      <rect
        x="26"
        y="14"
        width="74"
        height="66"
        rx="3"
        fill="currentColor"
        fillOpacity="0.141"
        transform="rotate(-3 60 45)"
      />
      <path
        d="M34 14h52v62H34zM40 20h40v50H40zM40 62l11-15 8 9 7-11 14 17M67 31.500a4 4 0 1 0 .01 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        transform="translate(-3 -2)"
      />
    </>
  ),
  history: (
    <>
      <rect
        x="26"
        y="14"
        width="74"
        height="66"
        rx="3"
        fill="currentColor"
        fillOpacity="0.141"
        transform="rotate(-3 60 45)"
      />
      <path
        d="M40 16h40M43 16v7h34v-7M47 23v44M54.500 23v44M65.500 23v44M73 23v44M41 67h38M37 74h46M41 67v7M79 67v7"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        transform="translate(-3 -2)"
      />
    </>
  ),
  natural_history: (
    <>
      <rect
        x="26"
        y="14"
        width="74"
        height="66"
        rx="3"
        fill="currentColor"
        fillOpacity="0.141"
        transform="rotate(-3 60 45)"
      />
      <path
        d="M63.0 47.0L63.2 47.3L63.4 47.6L63.5 48.0L63.6 48.3L63.6 48.8L63.6 49.2L63.5 49.6L63.4 50.1L63.2 50.5L62.9 50.9L62.6 51.4L62.2 51.7L61.8 52.1L61.3 52.4L60.7 52.7L60.1 53.0L59.5 53.2L58.8 53.3L58.1 53.3L57.3 53.3L56.6 53.2L55.8 53.1L55.1 52.8L54.3 52.5L53.6 52.1L52.9 51.6L52.3 51.1L51.7 50.5L51.2 49.8L50.7 49.0L50.3 48.2L50.0 47.3L49.8 46.4L49.7 45.5L49.7 44.6L49.8 43.6L50.0 42.6L50.3 41.6L50.8 40.7L51.3 39.7L52.0 38.9L52.7 38.0L53.6 37.2L54.6 36.5L55.6 35.9L56.8 35.4L58.0 34.9L59.2 34.6L60.5 34.4L61.9 34.3L63.3 34.4L64.7 34.5L66.0 34.8L67.4 35.2L68.7 35.8L70.0 36.5L71.2 37.3L72.4 38.2L73.4 39.2L74.4 40.4L75.2 41.6L75.9 42.9L76.5 44.3L76.9 45.8L77.2 47.3L77.3 48.9L77.2 50.5L77.0 52.0L76.6 53.6L76.0 55.1L75.2 56.6L74.3 58.1L73.2 59.5L72.0 60.7L70.6 61.9L69.1 63.0L67.5 63.9L65.7 64.7L63.9 65.3L61.9 65.7L60.0 66.0L57.9 66.1L55.9 66.1L53.8 65.8L51.8 65.3L49.8 64.7L47.9 63.9L46.0 62.9L44.3 61.7L42.6 60.4L41.1 58.9L39.8 57.2L38.6 55.4L37.6 53.6L36.8 51.6L36.2 49.5L35.8 47.4L35.7 45.2L35.8 43.0L36.1 40.8L36.7 38.6L37.5 36.5L38.5 34.4L39.7 32.5L41.2 30.6L42.9 28.8L44.7 27.2L46.8 25.8L49.0 24.5L51.3 23.5L53.8 22.6L56.4 22.0L59.0 21.6L61.7 21.4L64.4 21.5L67.1 21.8L69.8 22.4L72.5 23.2L75.0 24.2L77.5 25.5L79.8 27.0L82.0 28.7L84.0 30.7L85.8 32.8L87.4 35.1L88.7 37.5L89.8 40.0L90.6 42.7L91.1 45.4L91.3 48.2L91.3 51.0L90.9 53.8L90.3 56.6L89.3 59.4L88.1 62.0L86.5 64.6L84.7 67.0L82.6 69.2L80.3 71.3L77.8 73.2L75.0 74.8L72.1 76.2L69.1 77.3L65.9 78.2L62.6 78.8L59.2 79.1L55.8 79.0L52.4 78.7L49.0 78.1M57.1 55.1L53.9 64.4M50.4 51.8L41.1 56.6M47.8 44.1L37.5 41.7M52.3 35.9L46.6 27.6M63.0 32.5L65.0 22.9M74.3 37.4L82.9 31.7M79.3 49.2L89.8 50.5M73.5 62.0L80.2 69.5M58.6 67.9L57.9 77.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        transform="translate(-3 -2)"
      />
    </>
  ),
  science_technology: (
    <>
      <rect
        x="26"
        y="14"
        width="74"
        height="66"
        rx="3"
        fill="currentColor"
        fillOpacity="0.141"
        transform="rotate(-3 60 45)"
      />
      <path
        d="M83.5 41.2L90.8 42.6L90.8 49.4L83.5 50.8L81.1 57.5L85.8 63.2L81.4 68.4L75.0 64.8L68.8 68.3L68.7 75.8L62.0 76.9L59.4 70.0L52.4 68.8L47.5 74.4L41.6 71.0L44.1 64.0L39.5 58.5L32.2 59.7L29.9 53.3L36.3 49.6L36.3 42.4L29.9 38.7L32.2 32.3L39.5 33.5L44.1 28.0L41.6 21.0L47.5 17.6L52.4 23.2L59.4 22.0L62.0 15.1L68.7 16.2L68.8 23.7L75.0 27.2L81.4 23.6L85.8 28.8L81.1 34.5ZM60 37a9 9 0 1 0 .01 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        transform="translate(-3 -2)"
      />
    </>
  ),
  ethnology: (
    <>
      <rect
        x="26"
        y="14"
        width="74"
        height="66"
        rx="3"
        fill="currentColor"
        fillOpacity="0.141"
        transform="rotate(-3 60 45)"
      />
      <path
        d="M60 16a29 29 0 1 0 .01 0M31 45h58M60 16c-13 9-13 49 0 58M60 16c13 9 13 49 0 58M36 30c14 6 34 6 48 0M36 60c14-6 34-6 48 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        transform="translate(-3 -2)"
      />
    </>
  ),
  other: (
    <>
      <rect
        x="26"
        y="14"
        width="74"
        height="66"
        rx="3"
        fill="currentColor"
        fillOpacity="0.141"
        transform="rotate(-3 60 45)"
      />
      <path
        d="M30 34l30-18 30 18zM36 40v28M48 40v28M60 40v28M72 40v28M84 40v28M30 74h60M34 68h52M33 40h54"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        transform="translate(-3 -2)"
      />
    </>
  ),
} satisfies Record<Category, ReactNode>;

export function CategoryTile({ category }: { category: Category }) {
  return (
    <svg
      viewBox="0 0 120 90"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
      className={`thumb ink--${category}`}
    >
      {DRAWINGS[category]}
    </svg>
  );
}
