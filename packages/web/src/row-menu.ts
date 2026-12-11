// What a tree row's context menu offers: what its keys and its own buttons
// already do, and copying what names it.

import type { Action } from "./keys.ts";

/** A row as its menu sees it. */
export interface RowShape {
  kind: "session" | "terminal" | "environment" | "workspace" | "group" | "worktree";
  name: string;
  path?: string;
  /** Whether a row that folds is open. */
  open?: boolean;
  /** The titles of the row's own buttons. */
  buttons: readonly string[];
  /** What revealing its folder in the system's file manager is called, where it can be. */
  reveal?: string;
}

/** one choice: an action as its key runs it, a button of the row, a copy, revealing a folder, or opening or folding the row. */
export type Entry =
  | { label: string; action: Action }
  | { label: string; button: string }
  | { label: string; copy: string }
  | { label: string; reveal: string }
  | { label: string; open: true }
  | { label: string; fold: true };

export function rowEntries(row: RowShape): Entry[] {
  const copyName: Entry = { label: "Copy name", copy: row.name };
  switch (row.kind) {
    case "session":
      return [
        { label: "Open", open: true },
        { label: "Rename", action: "session.rename" },
        copyName,
        { label: "Stop", action: "session.stop" },
      ];
    case "terminal":
      return [{ label: "Open", open: true }, copyName];
    default:
      return [
        { label: row.open ? "Fold" : "Unfold", fold: true },
        ...row.buttons.map((title) => ({ label: title, button: title })),
        ...(row.path ? [{ label: "Copy path", copy: row.path }] : []),
        ...(row.path && row.reveal ? [{ label: row.reveal, reveal: row.path }] : []),
      ];
  }
}
