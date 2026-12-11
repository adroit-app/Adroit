// The keys a person reads with a mark rather than a name.

const GLYPHS: Readonly<Record<string, string>> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

/** `key` with the last key of its chord drawn as the mark it is read by, if it has one. */
export function keyGlyphs(key: string): string {
  return key.replace(
    /(^|\+)(Arrow(?:Up|Down|Left|Right))$/,
    (_, held: string, name: string) => `${held}${GLYPHS[name] ?? name}`,
  );
}
