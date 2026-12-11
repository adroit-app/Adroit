// What an editor provider draws, as the extension protocol tells it, and a
// line of it laid out in the segments a window draws.

export interface EditorStyle {
  fg?: string;
  bg?: string;
  sp?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  undercurl?: boolean;
  strikethrough?: boolean;
  reverse?: boolean;
}

export interface FrameLine {
  text: string;
  runs?: Array<{ from: number; to: number; style: EditorStyle }>;
}

export interface EditorFrame {
  lines: FrameLine[];
  cursor: { line: number; column: number } | null;
  mode: "normal" | "insert" | "visual" | "replace" | "cmdline" | "operator";
  popup: {
    items: Array<{ word: string; kind: string; menu: string }>;
    selected: number;
    line: number;
    column: number;
  } | null;
  cmdline: { text: string; cursor: number } | null;
  message: string | null;
}

/** A stretch of a line drawn alike. */
export interface Segment {
  text: string;
  style?: EditorStyle;
  cursor?: boolean;
}

/** The cells `char` takes: two for an East Asian wide or full-width one. */
export function cellWidth(char: string): 1 | 2 {
  const code = char.codePointAt(0) ?? 0;
  const wide =
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0x303e) ||
    (code >= 0x3041 && code <= 0x33ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xa000 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd);
  return wide ? 2 : 1;
}

/**
 * `line` in the segments it is drawn in: each in the style of the run its
 * first cell is in, and the character in the cell `cursor` marked.
 */
export function segments(line: FrameLine, cursor?: number): Segment[] {
  const out: Segment[] = [];
  const styleAt = (cell: number) =>
    line.runs?.find((run) => run.from <= cell && cell < run.to)?.style;
  let cell = 0;
  for (const char of line.text) {
    const style = styleAt(cell);
    const here = cell === cursor;
    const last = out.at(-1);
    if (last && !here && !last.cursor && last.style === style) last.text += char;
    else out.push({ text: char, ...(style && { style }), ...(here && { cursor: true }) });
    cell += cellWidth(char);
  }
  if (cursor !== undefined && cursor >= cell) out.push({ text: " ", cursor: true });
  return out;
}
