// What a file tree marks of the files version control sees changed in what
// is being worked on.

import type { FileChange, Repository } from "./work.ts";

/** The mark of a folder holding a changed file. */
export const HOLDS_CHANGE = "•";

/**
 * The letter of each changed file under `root`, by absolute path, and a dot
 * for each folder between it and `root`. git's two letters give the
 * worktree's when it has one, else the index's.
 */
export function changeMarks(root: string, read: Repository | undefined): Map<string, string> {
  const marks = new Map<string, string>();
  if (read?.root === undefined || read.look.at !== "files" || read.look.rev !== undefined)
    return marks;
  if (read.shown.state !== "files") return marks;
  const inside = root === "/" ? "/" : `${root}/`;
  const base = read.root === "/" ? "" : read.root;
  for (const change of read.shown.changes) {
    const path = `${base}/${change.path.replace(/\/$/, "")}`;
    if (!path.startsWith(inside)) continue;
    marks.set(path, letter(change.status));
    for (let cut = path.lastIndexOf("/"); cut > inside.length - 1; ) {
      const folder = path.slice(0, cut);
      if (marks.has(folder)) break;
      marks.set(folder, HOLDS_CHANGE);
      cut = folder.lastIndexOf("/");
    }
  }
  return marks;
}

/** What version control sees changed of the file at `path`, read of its worktree. */
export function changeAt(path: string, read: Repository | undefined): FileChange | undefined {
  if (read?.root === undefined || read.look.at !== "files" || read.look.rev !== undefined) return;
  if (read.shown.state !== "files") return;
  const base = read.root === "/" ? "" : read.root;
  return read.shown.changes.find((change) => `${base}/${change.path}` === path);
}

function letter(status: string): string {
  if (status === "??") return "?";
  const [index = " ", worktree = " "] = status;
  return worktree !== " " ? worktree : index;
}
