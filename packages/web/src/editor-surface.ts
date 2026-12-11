// An editor provider drawn in a conversation's input slot: the lines, the
// cursor, the completion menu and the command line it tells, with what the
// user types sent to it as keys and what they paste as text.

import { element } from "./dom.ts";
import { type EditorFrame, type EditorStyle, segments } from "./editor-frame.ts";
import { keyNotation, typedKeys } from "./editor-keys.ts";
import { type AskEditor, EditorRequests } from "./editor-requests.ts";
import { themeKind } from "./theme.ts";

export type { AskEditor };

/** Lines the editor grows to before it scrolls. */
const ROWS = 12;

/** The most bytes of keys sent at once; longer text is pasted. */
const KEYS_AT_ONCE = 4096;

export class EditorSurface {
  readonly element: HTMLElement;
  /** What is asked of the editor, in order. */
  readonly requests: EditorRequests;
  /** Told whenever keys or text are sent, before the editor draws them. */
  ontyped: (() => void) | undefined;
  readonly #ask: AskEditor;
  readonly #id: string;
  readonly #lines = element("div", { className: "editor-lines" });
  readonly #below = element("div", { className: "editor-below" });
  readonly #popup = element("ul", { className: "editor-popup", hidden: true });
  readonly #probe = element("span", { className: "editor-probe" }, "0".repeat(10));
  // Takes what is typed, composed through an input method included, at the
  // cursor, where what is being composed shows.
  readonly #input = element("textarea", {
    className: "editor-input",
    rows: 1,
    autocapitalize: "off",
    spellcheck: false,
  });
  #columns = 0;
  #rows = ROWS;
  readonly #reading: boolean;
  #resizing: ResizeObserver | undefined;

  /** With `reading`, it is a reader filling its place, not a prompt in the composer slot. */
  constructor(ask: AskEditor, id: string, reading = false) {
    this.#ask = ask;
    this.#reading = reading;
    this.#id = id;
    this.requests = new EditorRequests(ask, id);
    this.element = element(
      "div",
      reading
        ? { className: "editor-surface editor-reader" }
        : { className: "editor-surface", slot: "composer" },
      this.#lines,
      this.#popup,
      this.#below,
      this.#input,
      this.#probe,
    );
    // The chat focuses what it slotted, as it would focus its own composer.
    this.element.tabIndex = -1;
    this.element.addEventListener("focus", () => this.focus());
    this.element.addEventListener("mousedown", (event) => {
      event.preventDefault();
      this.focus();
    });
    this.#input.addEventListener("keydown", (event) => {
      // A key the page took as one of its bindings is not the text's.
      if (event.isComposing || event.defaultPrevented) return;
      const keys = keyNotation(event);
      if (keys === undefined) return;
      event.preventDefault();
      this.#keys(keys);
    });
    this.#input.addEventListener("input", (event) => {
      if (!(event as InputEvent).isComposing) this.#flush();
    });
    // Shown only while an input method composes, what it composes at the cursor.
    this.#input.addEventListener("compositionstart", () => this.#input.classList.add("composing"));
    this.#input.addEventListener("compositionend", () => {
      this.#input.classList.remove("composing");
      this.#flush();
    });
    this.#input.addEventListener("paste", (event) => {
      event.preventDefault();
      const text = event.clipboardData?.getData("text/plain") ?? "";
      if (text) this.#send({ op: "paste", text });
    });
  }

  /** Opens the editor holding `text`, as wide as the slot is. */
  async open(text: string): Promise<void> {
    this.#columns = this.#fit();
    this.#rows = this.#fitRows();
    await this.#ask({
      op: "open",
      editor: this.#id,
      text,
      columns: this.#columns,
      rows: this.#rows,
      background: themeKind(),
      ...(this.#reading ? { read: true } : {}),
    });
    this.#resizing = new ResizeObserver(() => {
      const columns = this.#fit();
      const rows = this.#fitRows();
      if (columns === this.#columns && rows === this.#rows) return;
      this.#columns = columns;
      this.#rows = rows;
      this.#send({ op: "resize", columns, rows });
    });
    this.#resizing.observe(this.element);
    // What shows below a reader's lines takes from their height.
    if (this.#reading) this.#resizing.observe(this.#lines);
  }

  focus(): void {
    this.#input.focus({ preventScroll: true });
  }

  /** Ends the editor, answering what it held. */
  close(): Promise<string> {
    this.#resizing?.disconnect();
    return this.requests.close();
  }

  /** Draws what the editor shows now. */
  draw(frame: EditorFrame): void {
    this.element.dataset.mode = frame.mode;
    this.#lines.replaceChildren(
      ...frame.lines.map((line, at) =>
        element(
          "div",
          { className: "editor-line" },
          ...segments(line, frame.cursor?.line === at ? frame.cursor.column : undefined).map(
            (segment) => {
              const span = element("span", {}, segment.text);
              paint(span, segment.style);
              if (segment.cursor) span.classList.add("editor-cursor");
              return span;
            },
          ),
        ),
      ),
    );
    this.#drawPopup(frame);
    const below = frame.cmdline
      ? segments({ text: frame.cmdline.text }, frame.cmdline.cursor)
      : frame.message
        ? [{ text: frame.message }]
        : [];
    this.#below.hidden = below.length === 0;
    this.#below.replaceChildren(
      ...below.map((segment) => {
        const span = element("span", {}, segment.text);
        if ("cursor" in segment && segment.cursor) span.classList.add("editor-cursor");
        return span;
      }),
    );
    this.#follow();
  }

  #drawPopup(frame: EditorFrame): void {
    const popup = frame.popup;
    this.#popup.hidden = popup === null || popup.items.length === 0;
    if (!popup) return;
    const cell = this.#cell();
    this.#popup.style.left = `${popup.column * cell}px`;
    this.#popup.style.top = `calc(${popup.line + 1} * var(--editor-line))`;
    this.#popup.style.bottom = "";
    this.#popup.replaceChildren(
      ...popup.items.map((item, at) =>
        element(
          "li",
          { className: at === popup.selected ? "editor-choice selected" : "editor-choice" },
          element("span", { className: "word" }, item.word),
          element("span", { className: "kind" }, item.kind),
          element("span", { className: "menu" }, item.menu),
        ),
      ),
    );
    // The prompt is written at the foot of its chat, which clips what hangs
    // below it: the menu opens above its line where there is more room.
    const room = (this.element.closest("adroit-chat") ?? document.body).getBoundingClientRect();
    const menu = this.#popup.getBoundingClientRect();
    if (menu.bottom > room.bottom && menu.top - room.top > room.bottom - menu.top) {
      this.#popup.style.top = "";
      this.#popup.style.bottom = `calc(100% - ${popup.line} * var(--editor-line))`;
    }
  }

  /** Puts the input where the cursor is, for an input method to show there. */
  #follow(): void {
    const cursor = this.element.querySelector<HTMLElement>(".editor-cursor");
    if (!cursor) return;
    this.#input.style.left = `${cursor.offsetLeft}px`;
    this.#input.style.top = `${cursor.offsetTop}px`;
  }

  #flush(): void {
    const text = this.#input.value;
    this.#input.value = "";
    if (!text) return;
    const keys = typedKeys(text);
    if (new TextEncoder().encode(keys).length > KEYS_AT_ONCE) this.#send({ op: "paste", text });
    else this.#keys(keys);
  }

  #keys(keys: string): void {
    void this.#send({ op: "keys", keys });
  }

  #send(request: Record<string, unknown>): void {
    if (request.op === "keys" || request.op === "paste") this.ontyped?.();
    void this.requests.send(request);
  }

  #cell(): number {
    return this.#probe.getBoundingClientRect().width / 10 || 8;
  }

  // A reader is as tall as its place; a prompt grows to a few lines.
  #fitRows(): number {
    if (!this.#reading) return ROWS;
    const line = Number.parseFloat(getComputedStyle(this.#lines).lineHeight) || 20;
    return Math.max(1, Math.floor(this.#lines.clientHeight / line));
  }

  #fit(): number {
    const width = this.#lines.clientWidth || this.element.clientWidth;
    return Math.max(20, Math.floor(width / this.#cell()));
  }
}

function paint(span: HTMLElement, style: EditorStyle | undefined): void {
  if (!style) return;
  const fg = style.reverse ? (style.bg ?? "var(--ground)") : style.fg;
  const bg = style.reverse ? (style.fg ?? "var(--text)") : style.bg;
  if (fg) span.style.color = fg;
  if (bg) span.style.backgroundColor = bg;
  if (style.bold) span.style.fontWeight = "bold";
  if (style.italic) span.style.fontStyle = "italic";
  const lines = [
    style.underline || style.undercurl ? "underline" : "",
    style.strikethrough ? "line-through" : "",
  ].filter(Boolean);
  if (lines.length > 0) {
    span.style.textDecorationLine = lines.join(" ");
    if (style.undercurl) span.style.textDecorationStyle = "wavy";
    if (style.sp) span.style.textDecorationColor = style.sp;
  }
}
