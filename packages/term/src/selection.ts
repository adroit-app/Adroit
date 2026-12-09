// Both candidates keep real text nodes; the clipboard only repairs row boundaries.
import { copied, type Line, type Model, type Position, type TextRange } from "./model.ts";

/** Shift overrides program mouse input, so its drag starts in the text, not the hidden input. */
export function beginSelection(root: HTMLElement, x: number, y: number): void {
  const caret = document.caretPositionFromPoint?.(x, y);
  const range = caret ? document.createRange() : document.caretRangeFromPoint?.(x, y);
  if (!range) return;
  if (caret) {
    range.setStart(caret.offsetNode, caret.offset);
    range.collapse(true);
  }
  if (!root.contains(range.startContainer)) return;
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

const rowSelector = "[data-row], [data-retained-row]";

function position(root: Element, node: Node, offset: number, end: boolean): Position | undefined {
  if (!root.contains(node)) return;
  const parent = node instanceof Element ? node : node.parentElement;
  const row = parent?.closest(rowSelector);
  if (row && root.contains(row)) {
    const prefix = document.createRange();
    prefix.selectNodeContents(row);
    prefix.setEnd(node, offset);
    return {
      row: [...root.querySelectorAll(rowSelector)].indexOf(row),
      offset: prefix.toString().length,
    };
  }
  const prefix = document.createRange();
  prefix.selectNodeContents(root);
  prefix.setEnd(node, offset);
  let remaining = prefix.toString().length;
  const rows = [...root.querySelectorAll(rowSelector)];
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (!row) continue;
    const length = row.textContent?.length ?? 0;
    if (remaining < length || (end && remaining === length) || index === rows.length - 1) {
      return { row: index, offset: Math.min(length, remaining) };
    }
    remaining -= length;
  }
}

export function selected(root: Element): TextRange | undefined {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  const start = position(root, range.startContainer, range.startOffset, false);
  const end = position(root, range.endContainer, range.endOffset, true);
  return start && end ? { start, end } : undefined;
}

export function selectAll(root: Element): void {
  const rows = root.querySelectorAll("[data-row]");
  const first = rows[0];
  const last = rows[rows.length - 1];
  if (!first || !last) return;
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(last, last.childNodes.length);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
}

// A retained row may no longer sit beside the row it originally wrapped into.
export interface RowText {
  line: Line;
  continues: boolean;
}

export function repairCopy(
  root: Element,
  model: () => Model | undefined,
  copiedText?: (text: string) => void,
  textForRow?: (row: Element) => RowText | undefined,
): () => void {
  const listener = (event: Event) => {
    const clipboard = (event as ClipboardEvent).clipboardData;
    const range = selected(root);
    const current = model();
    if (!clipboard || !range || !current) return;
    const snapshots = [...root.querySelectorAll(rowSelector)].map((row) => {
      if (textForRow) return textForRow(row);
      const index = Number(row.getAttribute("data-row"));
      const line = current.lines[index];
      return line ? { line, continues: current.lines[index + 1]?.continued === true } : undefined;
    });
    if (snapshots.some((snapshot) => !snapshot)) return;
    const rows = snapshots as RowText[];
    const text = copied(
      rows.map(({ line }, row) => ({ ...line, row })),
      range,
      (row) => rows[row]?.continues === true,
    );
    clipboard.setData("text/plain", text);
    event.preventDefault();
    copiedText?.(text);
  };
  root.ownerDocument.addEventListener("copy", listener);
  return () => root.ownerDocument.removeEventListener("copy", listener);
}

/** Only selected rows survive repainting; unselected history stays in felis. */
export class RetainedSelection {
  readonly #kept = document.createElement("div");
  readonly #lines = new WeakMap<Element, RowText>();
  #unlisten?: () => void;
  constructor(
    readonly root: HTMLElement,
    readonly rows: HTMLElement,
  ) {
    this.#kept.className = "term-selection-kept";
    this.#kept.setAttribute("aria-hidden", "true");
    root.append(this.#kept);
  }
  remember(row: Element, line: Line, continues: boolean): void {
    this.#lines.set(row, { line, continues });
  }
  text(row: Element): RowText | undefined {
    return this.#lines.get(row);
  }
  #clear = (): void => {
    if (!this.#kept.childElementCount) return;
    const selection = this.root.ownerDocument.getSelection();
    if (
      selection &&
      !selection.isCollapsed &&
      this.#kept.contains(selection.anchorNode) &&
      this.#kept.contains(selection.focusNode)
    )
      return;
    this.#kept.replaceChildren();
  };
  preserve(damaged: ReadonlySet<number>, height: number): void {
    if (!this.#unlisten) {
      this.root.ownerDocument.addEventListener("selectionchange", this.#clear);
      this.#unlisten = () =>
        this.root.ownerDocument.removeEventListener("selectionchange", this.#clear);
    }
    this.#clear();
    if (this.#kept.childElementCount) return;
    const selection = this.root.ownerDocument.getSelection();
    const range = selected(this.root);
    if (!selection || !range) return;
    const all = [...this.root.querySelectorAll(rowSelector)];
    const rows = all.slice(range.start.row, range.end.row + 1);
    if (!rows.length || !rows.every((row) => row.parentElement === this.rows)) return;
    if (
      !rows.some(
        (row) =>
          damaged.has(Number(row.getAttribute("data-row"))) ||
          Number(row.getAttribute("data-row")) >= height,
      )
    )
      return;
    const first = rows[0];
    const last = rows[rows.length - 1];
    if (!first || !last) return;
    const native = selection.getRangeAt(0);
    const forward =
      selection.anchorNode === native.startContainer &&
      selection.anchorOffset === native.startOffset;
    const start = point(first, range.start.offset);
    const end = point(last, range.end.offset);
    // Moving a selected node makes browsers retarget the live Range to its parent.
    // Keep the original endpoint nodes before moving anything, then restore them.
    const anchor: [Node, number] = rows.some((row) => row.contains(selection.anchorNode))
      ? [selection.anchorNode as Node, selection.anchorOffset]
      : forward
        ? start
        : end;
    const focus: [Node, number] = rows.some((row) => row.contains(selection.focusNode))
      ? [selection.focusNode as Node, selection.focusOffset]
      : forward
        ? end
        : start;
    for (const row of rows) {
      const replacement = row.cloneNode(true) as HTMLElement;
      const line = this.#lines.get(row);
      if (line) this.#lines.set(replacement, line);
      row.replaceWith(replacement);
      const number = row.getAttribute("data-row");
      row.removeAttribute("data-row");
      row.setAttribute("data-retained-row", number ?? "");
      this.#kept.append(row);
    }
    selection.setBaseAndExtent(...anchor, ...focus);
  }
  close(): void {
    this.#unlisten?.();
    this.#unlisten = undefined;
    this.#kept.replaceChildren();
  }
}

function point(row: Element, offset: number): [Node, number] {
  const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (remaining <= length) return [node, remaining];
    remaining -= length;
  }
  return [row, row.childNodes.length];
}
