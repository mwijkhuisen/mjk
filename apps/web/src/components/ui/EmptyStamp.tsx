/** The design's empty stamp: two dashed circles turned −6°, an optional "?" (decorative). */
export function EmptyStamp({ mark = false }: { mark?: boolean }) {
  return (
    <svg className="empty-stamp" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <g transform="rotate(-6 50 50)">
        <circle cx="50" cy="50" r="45" />
        <circle cx="50" cy="50" r="34" />
        {mark ? (
          <text className="empty-stamp__mark" x="50" y="50" textAnchor="middle" dominantBaseline="central">
            ?
          </text>
        ) : null}
      </g>
    </svg>
  );
}
