// What the menus of a file tree offer: the tree's own, and each row's.

import type { IconName } from "./icons.ts";
import type { Action } from "./keys.ts";

export type FileAct =
  | "open"
  | "tab"
  | "changes"
  | "file"
  | "directory"
  | "paste"
  | "again"
  | "session"
  | "terminal"
  | "mark"
  | "copy"
  | "move"
  | "path"
  | "reveal"
  | "trash";

export interface FileChoice {
  act: FileAct;
  label: string;
  icon: IconName;
  /** The action whose keys do the same on the selected row. */
  action?: Action;
  /** Whether it begins a group drawn apart from the one before. */
  apart?: boolean;
  disabled?: boolean;
  danger?: boolean;
}

/** What a tree can do, as its menus see it. */
export interface TreeAbilities {
  creates: boolean;
  operates: boolean;
  /** Whether something was copied or cut, to be pasted. */
  held: boolean;
  starts: boolean;
  /** What showing a row in the system's file manager is called, where it can be. */
  reveal?(directory: boolean): string;
}

export interface FileRow {
  directory: boolean;
  /** Whether version control sees the file changed and its changes can be shown. */
  changed: boolean;
  marked: boolean;
  /** How many entries are marked. */
  marks: number;
}

const paste = (held: boolean): FileChoice => ({
  act: "paste",
  label: "Paste here",
  icon: "files",
  action: "file.paste",
  disabled: !held,
});

/** The menu of the tree itself, whose choices act in the folder selected. */
export function treeChoices(can: TreeAbilities): FileChoice[] {
  return grouped(
    can.creates
      ? [
          { act: "file", label: "New file…", icon: "file", action: "file.new" },
          {
            act: "directory",
            label: "New directory…",
            icon: "folder-plus",
            action: "directory.new",
          },
        ]
      : [],
    [
      ...(can.operates ? [paste(can.held)] : []),
      { act: "again", label: "Read again", icon: "refresh" },
    ],
  );
}

/**
 * The menu of a row. One marked acts for every one marked, one that is not
 * for itself alone: what is pressed is what is acted on.
 */
export function rowChoices(row: FileRow, can: TreeAbilities): FileChoice[] {
  const several = row.marked && row.marks > 1 ? ` ${row.marks} marked` : "";
  return grouped(
    row.directory
      ? [
          ...(can.creates
            ? ([
                { act: "file", label: "New file here…", icon: "file", action: "file.new" },
                {
                  act: "directory",
                  label: "New directory here…",
                  icon: "folder-plus",
                  action: "directory.new",
                },
              ] satisfies FileChoice[])
            : []),
          ...(can.operates ? [paste(can.held)] : []),
        ]
      : [
          { act: "open", label: "Open", icon: "arrow-right" },
          { act: "tab", label: "Open in new tab", icon: "browser-plus", action: "cursor.open_tab" },
          ...(row.changed
            ? ([
                { act: "changes", label: "Show its changes", icon: "file-diff" },
              ] satisfies FileChoice[])
            : []),
        ],
    row.directory && can.starts
      ? [
          { act: "session", label: "New session here", icon: "message-plus" },
          { act: "terminal", label: "Terminal here", icon: "terminal" },
        ]
      : [],
    [
      ...(can.operates
        ? ([
            {
              act: "mark",
              label: row.marked ? "Unmark" : "Mark",
              icon: "check",
              action: "file.mark",
            },
            { act: "copy", label: `Copy${several}`, icon: "copy", action: "file.copy" },
            { act: "move", label: `Cut${several}`, icon: "arrow-right", action: "file.cut" },
          ] satisfies FileChoice[])
        : []),
      { act: "path", label: "Copy path", icon: "link" },
      ...(can.reveal
        ? ([
            { act: "reveal", label: can.reveal(row.directory), icon: "folder-open" },
          ] satisfies FileChoice[])
        : []),
    ],
    can.operates
      ? [
          {
            act: "trash",
            label: `Move${several} to the trash…`,
            icon: "trash",
            action: "file.trash",
            danger: true,
          },
        ]
      : [],
  );
}

function grouped(...groups: FileChoice[][]): FileChoice[] {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, at) =>
      group.map((choice, index) => (at > 0 && index === 0 ? { ...choice, apart: true } : choice)),
    );
}
