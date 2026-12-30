/** A line icon in the tile of a row. */
export function GlyphTile({ path }: { path: string }) {
  return (
    <span className="launcher-tile launcher-tile--action" aria-hidden="true">
      <Glyph path={path} />
    </span>
  );
}

/** A 24 x 24 line icon. */
export function Glyph({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}
