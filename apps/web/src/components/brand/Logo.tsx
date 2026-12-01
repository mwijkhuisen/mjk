// The stamp symbol is decorative; the accessible name is the brand text from config (the name as text
// until the trademark check, ADR-0006).
export function Logo({ brand }: { brand: string }) {
  return (
    <span className="logo">
      <svg className="logo__symbol" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
        <g transform="rotate(-8 50 50)">
          <circle cx="50" cy="50" r="44" fill="none" stroke="currentColor" strokeWidth="6" />
          <circle cx="50" cy="50" r="35.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <path d="M20.01 31H79.99M20.01 69H79.99" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="41" cy="23.5" r="1.9" fill="currentColor" />
          <circle cx="50" cy="21.5" r="1.9" fill="currentColor" />
          <circle cx="59" cy="23.5" r="1.9" fill="currentColor" />
          <circle cx="41" cy="76.5" r="1.9" fill="currentColor" />
          <circle cx="50" cy="78.5" r="1.9" fill="currentColor" />
          <circle cx="59" cy="76.5" r="1.9" fill="currentColor" />
          <path
            d="M34.6 63.36V36.64H44.68L49.96 55.28L55.32 36.64H65.4V63.36H58.8V42.68L52.68 63.36H47.2L41.16 42.68V63.36Z"
            fill="currentColor"
          />
        </g>
      </svg>
      <span className="logo__name">{brand}</span>
    </span>
  );
}
