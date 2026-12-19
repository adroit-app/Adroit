// The context menu of the tree's rows, drawn from the rows as the tree drew
// them.

import { showContextMenu } from "./context-menu.ts";
import { shiftClick } from "./dom.ts";
import type { Action } from "./keys.ts";
import {
  type Entry,
  type EnvironmentChange,
  type Held,
  type RowShape,
  rowEntries,
} from "./row-menu.ts";
import { status } from "./status-line.ts";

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

function isHeld(held: string | undefined): held is Held {
  return held === "only" || held === "default" || held === "other";
}

/** What the row menu does beyond the page's actions. */
export interface RowMenuParts {
  /** Runs one of the page's actions on the focused row. */
  run(action: Action): void;
  /** Reveals folders of the machine `machine`, where they can be, and what that is called. */
  reveal?(machine: string | undefined): { label: string; show(path: string): void } | undefined;
  /** Drafts a scratch session on the machine `machine`, for a row in no folder of its own. */
  scratch?(machine: string | undefined): void;
  /** Changes the environments of the machine whose environment's heading the row is. */
  environment?(change: EnvironmentChange, machine: string | undefined): void;
}

/** Shows the menu of the row a context menu was asked of in `tree`. */
export function bindRowMenu(tree: HTMLElement, parts: RowMenuParts, signal?: AbortSignal): void {
  tree.addEventListener(
    "contextmenu",
    (event) => {
      const row =
        event.target instanceof Element ? event.target.closest<HTMLElement>("[data-kind]") : null;
      const kind = row?.dataset.kind;
      if (!row || !isKind(kind)) return;
      event.preventDefault();
      const buttons = [...row.querySelectorAll<HTMLElement>(".list-row-start[title]")];
      const reveal = parts.reveal?.(machineOf(row));
      const shape: RowShape = {
        kind,
        name: row.querySelector(".list-row-name")?.textContent ?? "",
        ...(kind === "workspace" || kind === "worktree" ? { path: row.title } : {}),
        ...(isHeld(row.dataset.environment) ? { environment: row.dataset.environment } : {}),
        ...(kind === "session" ? { ended: row.dataset.ended !== undefined } : {}),
        open: row.ariaExpanded === "true",
        buttons: buttons.map((button) => button.title),
        ...(reveal ? { reveal: reveal.label } : {}),
      };
      // Read now: a row the tree redraws while the menu is open no longer stands in it.
      const at = where(row);
      row.focus({ preventScroll: true });
      showContextMenu(
        event.clientX,
        event.clientY,
        rowEntries(shape).map((entry) => ({
          label: entry.label,
          apart: entry.apart === true,
          run: () => choose(tree, at, entry, parts),
        })),
      );
    },
    { signal },
  );
}

function machineOf(row: HTMLElement): string | undefined {
  return row.closest<HTMLElement>("[data-machine]")?.dataset.machine;
}

/** Where a row stands in the tree, to find it again once the tree has redrawn it. */
function where(row: HTMLElement): string {
  const key = `[data-key="${CSS.escape(row.dataset.key ?? "")}"]`;
  const machine = machineOf(row);
  return machine === undefined ? key : `[data-machine="${CSS.escape(machine)}"] ${key}`;
}

function choose(tree: HTMLElement, at: string, entry: Entry, parts: RowMenuParts): void {
  // The tree draws its rows afresh as it changes; a row gone since is left be.
  const row = tree.querySelector<HTMLElement>(at);
  if (!row) return;
  const buttons = [...row.querySelectorAll<HTMLElement>(".list-row-start[title]")];
  row.focus({ preventScroll: true });
  if ("action" in entry) parts.run(entry.action);
  else if ("button" in entry) buttons.find((button) => button.title === entry.button)?.click();
  else if ("copy" in entry)
    void navigator.clipboard
      .writeText(entry.copy)
      .then(() => status.say(`Copied ${entry.copy}`))
      .catch((error: unknown) => status.failed("Nothing was copied", error));
  else if ("reveal" in entry) parts.reveal?.(machineOf(row))?.show(entry.reveal);
  else if ("environment" in entry) parts.environment?.(entry.environment, machineOf(row));
  else if ("start" in entry) {
    if (row.dataset.start) location.assign(row.dataset.start);
    else if (parts.scratch) parts.scratch(machineOf(row));
    else parts.run("session.new");
  } else if ("open" in entry && entry.open === "tab") shiftClick(row);
  else row.click();
}
