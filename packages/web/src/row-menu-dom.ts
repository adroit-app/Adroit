// The context menu of the tree's rows, drawn from the rows as the tree drew
// them.

import { showContextMenu } from "./context-menu.ts";
import { shiftClick } from "./dom.ts";
import { type Action, keysIn } from "./keys.ts";
import {
  type Entry,
  type EnvironmentChange,
  entryAction,
  entryIcon,
  type Held,
  type Reveal,
  type RowAct,
  type RowShape,
  rowEntries,
  swipeEntries,
} from "./row-menu.ts";
import { bindRowSwipe } from "./row-swipe.ts";
import type { Stage } from "./sessions.ts";
import { status } from "./status-line.ts";

const KINDS: readonly string[] = [
  "session",
  "terminal",
  "environment",
  "workspace",
  "group",
  "archive",
  "worktree",
  "file",
  "directory",
];

/** The kinds of row titled with their path. */
const PLACED: readonly string[] = ["workspace", "worktree", "file", "directory"];

/** What the tree does to each row it drew, for the row's menu to offer. */
const ACTS = new WeakMap<HTMLElement, readonly (RowAct & { run(): void })[]>();

export function offerActs(row: HTMLElement, acts: readonly (RowAct & { run(): void })[]): void {
  ACTS.set(row, acts);
}

/** Asks for the menu of the row `button` is in, as a context menu's press on it does. */
export function askRowMenu(button: HTMLElement): void {
  const at = button.getBoundingClientRect();
  button.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: at.right,
      clientY: at.bottom + 2,
    }),
  );
}

function isKind(kind: string | undefined): kind is RowShape["kind"] {
  return kind !== undefined && KINDS.includes(kind);
}

function isHeld(held: string | undefined): held is Held {
  return held === "only" || held === "default" || held === "other";
}

function isStage(stage: string | undefined): stage is Stage {
  return stage === "running" || stage === "resting" || stage === "closed";
}

/** What the row menu does beyond the page's actions. */
export interface RowMenuParts {
  /** Runs one of the page's actions on the focused row. */
  run(action: Action): void;
  /** Reveals files and folders of the machine `machine`, where they can be. */
  reveal?(machine: string | undefined): Reveal | undefined;
  /** Drafts a scratch session on the machine `machine`, for a row in no folder of its own. */
  scratch?(machine: string | undefined): void;
  /** Changes the environments of the machine whose environment's heading the row is. */
  environment?(change: EnvironmentChange, machine: string | undefined): void;
}

function shapeOf(row: HTMLElement, kind: RowShape["kind"], parts: RowMenuParts): RowShape {
  const reveal = parts.reveal?.(machineOf(row));
  return {
    kind,
    name: row.querySelector(".list-row-name")?.textContent ?? "",
    ...(PLACED.includes(kind) ? { path: row.title } : {}),
    ...(isHeld(row.dataset.environment) ? { environment: row.dataset.environment } : {}),
    ...(isStage(row.dataset.stage) ? { stage: row.dataset.stage } : {}),
    ...(kind === "terminal" ? { ended: row.dataset.ended !== undefined } : {}),
    open: row.ariaExpanded === "true",
    ...(kind === "workspace" || kind === "worktree"
      ? { starts: "all" as const }
      : kind === "group" &&
          (row.dataset.terminalCwd !== undefined || row.dataset.terminalChoose !== undefined)
        ? { starts: "terminals" as const }
        : {}),
    acts: ACTS.get(row) ?? [],
    ...(reveal ? { reveal: reveal.label(kind !== "file") } : {}),
  };
}

/**
 * Shows the menu of the row a context menu was asked of in `tree`, and what a
 * row swiped by touch offers, its menu first: an iPhone asks for no context
 * menu on a long press.
 */
export function bindRowMenu(tree: HTMLElement, parts: RowMenuParts, signal?: AbortSignal): void {
  tree.addEventListener(
    "contextmenu",
    (event) => {
      const row =
        event.target instanceof Element ? event.target.closest<HTMLElement>("[data-kind]") : null;
      const kind = row?.dataset.kind;
      if (!row || !isKind(kind)) return;
      event.preventDefault();
      const shape = shapeOf(row, kind, parts);
      // Read now: a row the tree redraws while the menu is open no longer stands in it.
      const at = where(row);
      row.focus({ preventScroll: true });
      showContextMenu(
        event.clientX,
        event.clientY,
        rowEntries(shape).map((entry) => ({
          ...keysFor(entry),
          label: entry.label,
          icon: entryIcon(entry),
          apart: entry.apart === true,
          disabled: "disabled" in entry && entry.disabled === true,
          run: () => choose(tree, at, entry, parts),
        })),
      );
    },
    { signal },
  );
  bindRowSwipe(
    tree,
    {
      actions(row) {
        const { kind } = row.dataset;
        const entries = isKind(kind) ? swipeEntries(shapeOf(row, kind, parts)) : undefined;
        if (!entries) return [];
        const at = where(row);
        return [
          {
            label: "More",
            icon: "dots",
            run(clientX, clientY) {
              tree.querySelector(at)?.dispatchEvent(
                new MouseEvent("contextmenu", {
                  bubbles: true,
                  cancelable: true,
                  clientX,
                  clientY,
                }),
              );
            },
          },
          ...entries.map((entry) => ({
            label: entry.label,
            icon: entryIcon(entry),
            danger: !("mild" in entry),
            run: () => choose(tree, at, entry, parts),
          })),
        ];
      },
      place: where,
    },
    signal,
  );
}

/** The keys that do it on the row. */
function keysFor(entry: Entry): { keys?: string } {
  const action = entryAction(entry);
  const keys = action && keysIn(action, "tree");
  return keys === undefined ? {} : { keys };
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
  row.focus({ preventScroll: true });
  if ("action" in entry) parts.run(entry.action);
  else if ("act" in entry)
    ACTS.get(row)
      ?.find((act) => act.label === entry.act && !act.disabled)
      ?.run();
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
    else parts.run("session.scratch_tab");
  } else if ("open" in entry && entry.open === "tab") shiftClick(row);
  else row.click();
}
