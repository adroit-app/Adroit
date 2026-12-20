import { element } from "./dom.ts";
import type { DiffLine } from "./work.ts";

/** A diff as the page draws one. */
export function diffLines(lines: readonly DiffLine[]): HTMLElement {
  const drawn = element("pre", { className: "diff" });
  // Appended one by one: a diff may hold more lines than a call takes arguments.
  for (const line of lines)
    drawn.append(element("span", { className: line.kind }, `${line.text}\n`));
  return drawn;
}
