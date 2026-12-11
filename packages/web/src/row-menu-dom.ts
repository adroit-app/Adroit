// The context menu of the tree's rows, drawn from the rows as the tree drew
// them.

import { showContextMenu } from "./context-menu.ts";
import type { Action } from "./keys.ts";
import { type Entry, type RowShape, rowEntries } from "./row-menu.ts";

const KINDS: readonly string[] = [
  "session",
  "terminal",
  "environment",
  "workspace",
  "group",
  "worktree",
];

function isKind(kind: string | undefined): kind is RowShape["kind"] {
  return kind !== undefined && KINDS.includes(kind);
}

/** Shows the menu of the row a context menu was asked of in `tree`, running actions with `run`. */
export function bindRowMenu(
  tree: HTMLElement,
  run: (action: Action) => void,
  signal?: AbortSignal,
): void {
  tree.addEventListener(
    "contextmenu",
    (event) => {
      const row =
        event.target instanceof Element ? event.target.closest<HTMLElement>("[data-kind]") : null;
      const kind = row?.dataset.kind;
      if (!row || !isKind(kind)) return;
      event.preventDefault();
      const buttons = [...row.querySelectorAll<HTMLElement>(".list-row-start[title]")];
      const shape: RowShape = {
        kind,
        name: row.querySelector(".list-row-name")?.textContent ?? "",
        ...(kind === "workspace" || kind === "worktree" ? { path: row.title } : {}),
        open: row.ariaExpanded === "true",
        buttons: buttons.map((button) => button.title),
      };
      row.focus({ preventScroll: true });
      showContextMenu(
        event.clientX,
        event.clientY,
        rowEntries(shape).map((entry) => ({
          label: entry.label,
          run: () => choose(tree, where(row), entry, run),
        })),
      );
    },
    { signal },
  );
}

/** Where a row stands in the tree, to find it again once the tree has redrawn it. */
function where(row: HTMLElement): string {
  const key = `[data-key="${CSS.escape(row.dataset.key ?? "")}"]`;
  const machine = row.closest<HTMLElement>("[data-machine]")?.dataset.machine;
  return machine === undefined ? key : `[data-machine="${CSS.escape(machine)}"] ${key}`;
}

function choose(tree: HTMLElement, at: string, entry: Entry, run: (action: Action) => void): void {
  // The tree draws its rows afresh as it changes; a row gone since is left be.
  const row = tree.querySelector<HTMLElement>(at);
  if (!row) return;
  const buttons = [...row.querySelectorAll<HTMLElement>(".list-row-start[title]")];
  row.focus({ preventScroll: true });
  if ("action" in entry) run(entry.action);
  else if ("button" in entry) buttons.find((button) => button.title === entry.button)?.click();
  else if ("copy" in entry) void navigator.clipboard.writeText(entry.copy).catch(() => {});
  else row.click();
}
