// The worker's presentation data: felis keeps cells; the page keeps rows.

export interface Style {
  fg: string;
  bg: string;
  defaultBg?: boolean;
  bold: boolean;
  italic: boolean;
  underline: "solid" | "double" | "wavy" | "dotted" | "dashed" | null;
  underlineColor: string;
  strike: boolean;
  overline: boolean;
  blink: boolean;
}
export interface Run {
  text: string;
  width: number;
  wide: boolean;
  apart: boolean;
  style: Style;
}
export interface Line {
  row: number;
  padding: number;
  continued: boolean;
  runs: Run[];
}
export interface Cursor {
  row: number;
  col: number;
  width: number;
  shape: "block" | "underline" | "bar";
  blink: boolean;
  color?: string;
  glyph?: string;
  glyphStyle?: Style;
  apart?: boolean;
}
export interface ImageTexture {
  id: number;
  width: number;
  height: number;
  blob: Blob;
}
export interface ImageDraw {
  image: number;
  imageSize: [number, number];
  src: [number, number, number, number];
  dst: [number, number, number, number];
}
export interface ImageUpdate {
  retained: number[];
  textures: ImageTexture[];
  underBg: ImageDraw[];
  underText: ImageDraw[];
  aboveText: ImageDraw[];
}
export interface ImageModel {
  textures: Map<number, ImageTexture>;
  underBg: ImageDraw[];
  underText: ImageDraw[];
  aboveText: ImageDraw[];
}
export interface CellSize {
  width: number;
  height: number;
}
export interface Update {
  ready: boolean;
  images?: ImageUpdate;
  rows: number;
  cols: number;
  lines: Line[];
  cursor: Cursor | null;
  title: string | null;
  cwd: string | null;
  background: string;
  mouse: boolean;
  viewport: { offset: number; max: number };
}
export type Model = Omit<Update, "ready" | "images"> & { images: ImageModel };
export interface Position {
  row: number;
  offset: number;
}
export interface TextRange {
  start: Position;
  end: Position;
}

/** Retain row identities so a renderer can leave undamaged DOM alone. */
export function apply(previous: Model | undefined, update: Update): Model | undefined {
  if (!update.ready) return previous;
  const lines = Array.from(
    { length: update.rows },
    (_, row): Line =>
      previous?.cols === update.cols && previous.lines[row] !== undefined
        ? previous.lines[row]
        : { row, padding: 0, continued: false, runs: [] },
  );
  for (const line of update.lines)
    if (line.row >= 0 && line.row < lines.length) lines[line.row] = line;
  const images: ImageModel = update.images
    ? {
        textures: new Map(
          [...(previous?.images.textures ?? [])].filter(([id]) =>
            update.images?.retained.includes(id),
          ),
        ),
        underBg: update.images.underBg,
        underText: update.images.underText,
        aboveText: update.images.aboveText,
      }
    : (previous?.images ?? { textures: new Map(), underBg: [], underText: [], aboveText: [] });
  for (const texture of update.images?.textures ?? []) images.textures.set(texture.id, texture);
  return {
    images,
    rows: update.rows,
    cols: update.cols,
    lines,
    cursor: update.cursor,
    title: update.title,
    cwd: update.cwd,
    background: update.background,
    mouse: update.mouse,
    viewport: update.viewport,
  };
}

/** DOM ranges count UTF-16 units; terminal columns are used only for drawing. */
export function copied(
  lines: readonly Line[],
  range: TextRange,
  continues?: (row: number) => boolean,
): string {
  let { start, end } = range;
  if (start.row > end.row || (start.row === end.row && start.offset > end.offset))
    [start, end] = [end, start];
  const rows = new Map(lines.map((line) => [line.row, line]));
  const first = Math.max(0, start.row);
  const last = Math.min(lines.length - 1, end.row);
  let result = "";
  for (let row = first; row <= last; row++) {
    const text =
      rows
        .get(row)
        ?.runs.map((run) => run.text)
        .join("") ?? "";
    const contentEnd = Math.max(0, text.length - (rows.get(row)?.padding ?? 0));
    const from = row === start.row ? Math.max(0, Math.min(text.length, start.offset)) : 0;
    const to = row === end.row ? Math.max(0, Math.min(text.length, end.offset)) : text.length;
    const continued = continues ? continues(row) : rows.get(row + 1)?.continued === true;
    let part = text.slice(Math.min(from, contentEnd), Math.min(to, contentEnd));
    if (to >= contentEnd && !continued) part = part.replace(/ +$/u, "");
    result += part;
    if (row < last && !continued) result += "\n";
  }
  return result;
}
