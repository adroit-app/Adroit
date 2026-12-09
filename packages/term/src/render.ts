// Two presentations of the same rows. Neither reads terminal escape sequences.
import { ImageLayers } from "./images.ts";
import { RetainedSelection, type RowText } from "./selection.ts";
import { block } from "./blocks.ts";
import type { Cursor, Line, Model, Run, Style } from "./model.ts";

const SVG = "http://www.w3.org/2000/svg";
export interface Metrics {
  cellWidth: number;
  cellHeight: number;
  fontSize: number;
}
export interface Renderer {
  element: HTMLElement | SVGSVGElement;
  draw(model: Model, metrics: Metrics): void;
}

function textStyle(style: CSSStyleDeclaration, look: Style): void {
  style.color = look.fg;
  style.fontWeight = look.bold ? "600" : "400";
  style.fontStyle = look.italic ? "italic" : "normal";
  style.textDecorationLine =
    [
      look.underline ? "underline" : "",
      look.strike ? "line-through" : "",
      look.overline ? "overline" : "",
    ]
      .filter(Boolean)
      .join(" ") || "none";
  style.textDecorationStyle = look.underline ?? "solid";
  style.textDecorationColor = look.underlineColor;
}

function sizedText(style: CSSStyleDeclaration, run: Run, metrics: Metrics): void {
  style.fontSize = `${run.wide ? Math.min(2 * metrics.cellWidth, metrics.cellHeight) : metrics.fontSize}px`;
  style.textAlign = run.apart ? "center" : "left";
}

function domRun(run: Run, metrics: Metrics, background: boolean): HTMLSpanElement {
  const span = document.createElement("span");
  span.textContent = run.text;
  span.className = run.style.blink ? "term-run term-blink" : "term-run";
  span.style.width = `${run.width * metrics.cellWidth}px`;
  if (background) span.style.backgroundColor = run.style.bg;
  textStyle(span.style, run.style);
  sizedText(span.style, run, metrics);
  const painted = run.apart ? block(run.text) : undefined;
  if (painted) {
    span.style.color = "transparent";
    const fill = `${run.style.fg}${Math.round(painted.alpha * 255)
      .toString(16)
      .padStart(2, "0")}`;
    span.style.backgroundImage = painted.parts
      .map(() => `linear-gradient(${fill},${fill})`)
      .join(",");
    span.style.backgroundRepeat = "no-repeat";
    span.style.backgroundPosition = painted.parts
      .map(
        ([left, top]) => `${left * run.width * metrics.cellWidth}px ${top * metrics.cellHeight}px`,
      )
      .join(",");
    span.style.backgroundSize = painted.parts
      .map(
        ([left, top, right, bottom]) =>
          `${(right - left) * run.width * metrics.cellWidth}px ${(bottom - top) * metrics.cellHeight}px`,
      )
      .join(",");
  }
  return span;
}

function cursorRect(cursor: Cursor, metrics: Metrics): [number, number, number, number] {
  const width = cursor.shape === "bar" ? 2 : cursor.width * metrics.cellWidth;
  const height = cursor.shape === "underline" ? 2 : metrics.cellHeight;
  return [
    cursor.col * metrics.cellWidth,
    cursor.row * metrics.cellHeight + (cursor.shape === "underline" ? metrics.cellHeight - 2 : 0),
    width,
    height,
  ];
}

function changed(
  previous: Model | undefined,
  model: Model,
  old: Metrics | undefined,
  metrics: Metrics,
): Line[] {
  const full =
    !previous ||
    previous.cols !== model.cols ||
    !old ||
    old.cellWidth !== metrics.cellWidth ||
    old.cellHeight !== metrics.cellHeight ||
    old.fontSize !== metrics.fontSize;
  return full ? model.lines : model.lines.filter((line) => previous.lines[line.row] !== line);
}

export class DomRenderer implements Renderer {
  readonly element = document.createElement("div");
  readonly #rows = document.createElement("div");
  readonly #backgrounds = document.createElement("div");
  readonly #images = new ImageLayers();
  readonly #cursor = document.createElement("div");
  readonly #selection = new RetainedSelection(this.element, this.#rows);
  #separateBackgrounds = false;
  #cursorGlyph = "";
  #model?: Model;
  #metrics?: Metrics;
  constructor() {
    this.element.className = "term-screen term-dom";
    this.element.tabIndex = 0;
    this.element.setAttribute("role", "textbox");
    this.element.setAttribute("aria-readonly", "true");
    this.element.setAttribute("aria-label", "DOM terminal output");
    this.#cursor.className = "term-cursor";
    this.#cursor.setAttribute("aria-hidden", "true");
    this.#rows.className = "term-text";
    this.#backgrounds.className = "term-backgrounds";
    this.#backgrounds.setAttribute("aria-hidden", "true");
    this.element.append(
      this.#images.underBg,
      this.#backgrounds,
      this.#images.underText,
      this.#rows,
      this.#images.aboveText,
      this.#cursor,
    );
  }
  text(row: Element): RowText | undefined {
    return this.#selection.text(row);
  }
  close(): void {
    this.#selection.close();
    this.#images.close();
  }
  draw(model: Model, metrics: Metrics): void {
    // Text-only and above-text images keep the original single-pass row DOM.
    const separate = model.images.underBg.length > 0 || model.images.underText.length > 0;
    const damage =
      separate !== this.#separateBackgrounds
        ? model.lines
        : changed(this.#model, model, this.#metrics, metrics);
    this.#separateBackgrounds = separate;
    this.#selection.preserve(new Set(damage.map((line) => line.row)), model.rows);
    this.element.style.width = `${model.cols * metrics.cellWidth}px`;
    this.element.style.height = `${model.rows * metrics.cellHeight}px`;
    this.element.style.background = model.background;
    const backgrounds = separate ? model.rows : 0;
    while (this.#backgrounds.children.length > backgrounds)
      this.#backgrounds.lastElementChild?.remove();
    while (this.#backgrounds.children.length < backgrounds) {
      const row = document.createElement("div");
      row.className = "term-background-row";
      this.#backgrounds.append(row);
    }
    while (this.#rows.children.length > model.rows) this.#rows.lastElementChild?.remove();
    while (this.#rows.children.length < model.rows) {
      const row = document.createElement("div");
      row.className = "term-row";
      row.dataset.row = String(this.#rows.children.length);
      this.#rows.append(row);
    }
    for (const line of damage) {
      const background = this.#backgrounds.children[line.row] as HTMLElement | undefined;
      if (background) {
        background.style.height = `${metrics.cellHeight}px`;
        background.replaceChildren(
          ...line.runs.map((run) => {
            const span = document.createElement("span");
            span.style.width = `${run.width * metrics.cellWidth}px`;
            span.style.backgroundColor = run.style.defaultBg ? "transparent" : run.style.bg;
            return span;
          }),
        );
      }
      const row = this.#rows.children[line.row] as HTMLElement;
      row.style.height = `${metrics.cellHeight}px`;
      row.style.lineHeight = `${metrics.cellHeight}px`;
      row.replaceChildren(...line.runs.map((run) => domRun(run, metrics, !separate)));
    }
    for (const line of model.lines) {
      const row = this.#rows.children[line.row];
      if (row) this.#selection.remember(row, line, model.lines[line.row + 1]?.continued === true);
    }
    this.#images.draw(model.images);
    this.#cursor.hidden = model.cursor === null;
    this.#cursor.classList.toggle("term-cursor-blinking", model.cursor?.blink === true);
    if (model.cursor) {
      const cursor = model.cursor;
      this.#cursor.dataset.shape = cursor.shape;
      this.#cursor.style.lineHeight = `${metrics.cellHeight}px`;
      this.#cursor.style.backgroundColor = cursor.color ?? "#cdcecf";
      if (cursor.shape === "block" && cursor.glyphStyle && cursor.glyph !== undefined) {
        const run: Run = {
          text: cursor.glyph,
          width: cursor.width,
          wide: cursor.width > 1,
          apart: cursor.apart ?? false,
          style: cursor.glyphStyle,
        };
        const signature = JSON.stringify([run, metrics]);
        if (signature !== this.#cursorGlyph) {
          const glyph = domRun(run, metrics, false);
          glyph.classList.add("term-cursor-glyph");
          glyph.setAttribute("aria-hidden", "true");
          this.#cursor.replaceChildren(glyph);
          this.#cursorGlyph = signature;
        }
      } else {
        this.#cursor.replaceChildren();
        this.#cursorGlyph = "";
      }
      const [left, top, width, height] = cursorRect(model.cursor, metrics);
      Object.assign(this.#cursor.style, {
        left: `${left}px`,
        top: `${top}px`,
        width: `${width}px`,
        height: `${height}px`,
      });
    }
    this.#model = model;
    this.#metrics = metrics;
  }
}

export class SvgRenderer implements Renderer {
  readonly element = document.createElementNS(SVG, "svg");
  readonly #rows = document.createElementNS(SVG, "g");
  readonly #cursor = document.createElementNS(SVG, "rect");
  #model?: Model;
  #metrics?: Metrics;
  constructor() {
    this.element.classList.add("term-screen", "term-svg");
    this.element.setAttribute("tabindex", "0");
    this.element.setAttribute("role", "textbox");
    this.element.setAttribute("aria-readonly", "true");
    this.element.setAttribute("aria-label", "SVG terminal output");
    this.#cursor.classList.add("term-cursor");
    this.#cursor.setAttribute("aria-hidden", "true");
    this.element.append(this.#rows, this.#cursor);
  }
  draw(model: Model, metrics: Metrics): void {
    const width = model.cols * metrics.cellWidth;
    const height = model.rows * metrics.cellHeight;
    this.element.setAttribute("width", String(width));
    this.element.setAttribute("height", String(height));
    this.element.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this.element.style.background = model.background;
    while (this.#rows.children.length > model.rows) this.#rows.lastElementChild?.remove();
    while (this.#rows.children.length < model.rows) {
      const row = document.createElementNS(SVG, "g");
      row.dataset.row = String(this.#rows.children.length);
      this.#rows.append(row);
    }
    for (const line of changed(this.#model, model, this.#metrics, metrics)) {
      const row = this.#rows.children[line.row] as SVGGElement;
      const nodes: SVGElement[] = [];
      let col = 0;
      for (const run of line.runs) {
        const x = col * metrics.cellWidth;
        const y = line.row * metrics.cellHeight;
        const width = run.width * metrics.cellWidth;
        const bg = document.createElementNS(SVG, "rect");
        for (const [key, value] of Object.entries({
          x,
          y,
          width,
          height: metrics.cellHeight,
          fill: run.style.bg,
        }))
          bg.setAttribute(key, String(value));
        bg.style.pointerEvents = "none";
        if (run.style.bg !== model.background) nodes.push(bg);
        const text = document.createElementNS(SVG, "text");
        text.textContent = run.text;
        text.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
        text.style.whiteSpace = "pre";
        text.setAttribute("x", String(x));
        text.setAttribute("y", String(y + metrics.cellHeight / 2));
        text.setAttribute("dominant-baseline", "central");
        text.setAttribute("textLength", String(width));
        text.setAttribute("lengthAdjust", "spacingAndGlyphs");
        text.setAttribute("fill", run.style.fg);
        textStyle(text.style, run.style);
        sizedText(text.style, run, metrics);
        const painted = run.apart ? block(run.text) : undefined;
        if (painted) {
          text.setAttribute("fill", "transparent");
          text.style.color = "transparent";
        }
        nodes.push(text);
        if (painted)
          for (const [left, top, right, bottom] of painted.parts) {
            const part = document.createElementNS(SVG, "rect");
            for (const [key, value] of Object.entries({
              x: x + left * width,
              y: y + top * metrics.cellHeight,
              width: (right - left) * width,
              height: (bottom - top) * metrics.cellHeight,
              fill: run.style.fg,
              "fill-opacity": painted.alpha,
            }))
              part.setAttribute(key, String(value));
            part.style.pointerEvents = "none";
            nodes.push(part);
          }
        col += run.width;
      }
      row.replaceChildren(...nodes);
    }
    this.#cursor.style.display = model.cursor ? "" : "none";
    if (model.cursor) {
      const [x, y, width, height] = cursorRect(model.cursor, metrics);
      for (const [key, value] of Object.entries({ x, y, width, height }))
        this.#cursor.setAttribute(key, String(value));
    }
    this.#model = model;
    this.#metrics = metrics;
  }
}
