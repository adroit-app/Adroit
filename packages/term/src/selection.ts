// Both candidates keep real text nodes; the clipboard only repairs row boundaries.
import { copied, type Model, type Position, type TextRange } from "./model.ts";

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

function position(root: Element, node: Node, offset: number, end: boolean): Position | undefined {
  if (!root.contains(node)) return;
  const parent = node instanceof Element ? node : node.parentElement;
  const row = parent?.closest("[data-row]");
  if (row && root.contains(row)) {
    const prefix = document.createRange();
    prefix.selectNodeContents(row);
    prefix.setEnd(node, offset);
    return { row: Number(row.getAttribute("data-row")), offset: prefix.toString().length };
  }
  const prefix = document.createRange();
  prefix.selectNodeContents(root);
  prefix.setEnd(node, offset);
  let remaining = prefix.toString().length;
  const rows = [...root.querySelectorAll("[data-row]")];
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (!row) continue;
    const length = row.textContent?.length ?? 0;
    if (remaining < length || (end && remaining === length) || index === rows.length - 1) {
      return { row: Number(row.getAttribute("data-row")), offset: Math.min(length, remaining) };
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

export function repairCopy(
  root: Element,
  model: () => Model | undefined,
  copiedText?: (text: string) => void,
): () => void {
  const listener = (event: Event) => {
    const clipboard = (event as ClipboardEvent).clipboardData;
    const range = selected(root);
    const current = model();
    if (!clipboard || !range || !current) return;
    const text = copied(current.lines, range);
    clipboard.setData("text/plain", text);
    event.preventDefault();
    copiedText?.(text);
  };
  root.ownerDocument.addEventListener("copy", listener);
  return () => root.ownerDocument.removeEventListener("copy", listener);
}
