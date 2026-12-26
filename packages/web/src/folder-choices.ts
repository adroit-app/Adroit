// The folders the folder chooser offers, found the way the picker finds them.

import { wordsOf } from "./match.ts";
import { folderItems, type PickerListed, type PickerRow, pathRows, pickerRows } from "./picker.ts";
import type { Session } from "./sessions.ts";
import { homePath, isPath, startsIn } from "./start-folders.ts";

/** What is known of a machine's folders before walking through them. */
export interface FolderPlace {
  sessions: ReadonlyArray<Pick<Session, "cwd" | "workspace" | "worktree" | "started" | "scratch">>;
  roots: readonly string[];
  folders: readonly string[];
  repositories: readonly string[];
  home: string | null;
}

export interface FolderChoice {
  folder: string;
  row: PickerRow;
  kind: "This folder" | "Recent" | "Repository" | "Folder";
}

/** The folders `typed` finds, the best first; `listed` is what the folder it leads to holds. */
export function folderChoices(
  place: FolderPlace,
  typed: string,
  listed?: PickerListed,
): FolderChoice[] {
  const items = folderItems({
    key: "",
    sessions: place.sessions,
    folders: [...place.roots, ...place.folders, ...place.repositories],
    home: place.home,
  });
  const path = isPath(typed);
  const rows = path
    ? pathRows(items, typed.trim(), { key: "", home: place.home }, listed)
    : pickerRows(items, { kind: "words", words: wordsOf(typed) }).rows;
  const recent = new Set(items.filter(({ time }) => time > 0).map(({ thing }) => thing.cwd));
  const repositories = new Set(place.repositories);
  const itself = path && namesWhole(typed) ? listed?.folder : undefined;
  return rows.flatMap((row) => {
    const folder = row.cwd;
    if (row.kind !== "folder" || folder === null) return [];
    const kind =
      folder === itself
        ? "This folder"
        : recent.has(folder)
          ? "Recent"
          : repositories.has(folder)
            ? "Repository"
            : "Folder";
    return [{ folder, row, kind }];
  });
}

/** What to type to look inside `folder`. */
export function goingInto(folder: string, home: string | null): string {
  const path = homePath(folder, home);
  return path.endsWith("/") ? path : `${path}/`;
}

/**
 * The folder above the one the path `typed` leads to, as the machine `listed`
 * it once it has; null where there is none to go to.
 */
export function aboveTyped(
  typed: string,
  home: string | null,
  listed?: Pick<PickerListed, "folder">,
): string | null {
  if (!isPath(typed)) return null;
  if (listed && !namesWhole(typed)) return listed.folder;
  const full = listed?.folder ?? startsIn(typed, home);
  if (!full.startsWith("/") || full === "/") return null;
  return full.slice(0, full.lastIndexOf("/")) || "/";
}

/** Whether the path `typed` ends in a folder's whole name rather than in the start of one. */
function namesWhole(typed: string): boolean {
  return /(^~|\/)$/.test(typed.trim());
}
