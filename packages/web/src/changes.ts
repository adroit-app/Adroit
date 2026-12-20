// Where the repository view goes: what is being worked on, a revision's
// files, one file's diff, or the history.

import type { Commit, FileChange, Look, Repository } from "./work.ts";

/** What the repository view goes through. */
export type ViewLook = Extract<Look, { at: "files" | "diff" | "log" }>;

/** Where going back from `look` leads; none from what is being worked on or the history. */
export function back(look: ViewLook): ViewLook | undefined {
  switch (look.at) {
    case "diff":
      return look.rev === undefined ? { at: "files" } : { at: "files", rev: look.rev };
    case "files":
      return look.rev === undefined ? undefined : { at: "log" };
    case "log":
      return undefined;
  }
}

/** Whether `read` was read for `look` at `path`, rather than for what was looked at before. */
export function answers(read: Repository | undefined, path: string, look: Look): boolean {
  return read !== undefined && read.path === path && sameLook(read.look, look);
}

function sameLook(a: Look, b: Look): boolean {
  const rev = (look: Look) => ("rev" in look ? look.rev : undefined);
  if (a.at !== b.at || rev(a) !== rev(b)) return false;
  if (!("change" in a && "change" in b)) return true;
  return (
    a.change.status === b.change.status &&
    a.change.path === b.change.path &&
    a.change.from === b.change.from
  );
}

/** A change as a row names it. */
export function changeName(change: FileChange): string {
  return change.from === undefined ? change.path : `${change.from} → ${change.path}`;
}

/** What a history row marks a commit with, beside its subject. */
export function commitMarks(commit: Commit): string[] {
  return [
    ...(commit.current ? ["@"] : []),
    ...(commit.conflict ? ["conflict"] : []),
    ...(commit.empty ? ["empty"] : []),
    ...(commit.bookmarks ?? []),
  ];
}

/** The class a mark of `commitMarks` is drawn with. */
export function markClass(mark: string): string {
  if (mark === "@") return "current";
  if (mark === "conflict") return "conflict";
  return mark === "empty" ? "" : "bookmark";
}

/** Whether `look` is in the history rather than in what is being worked on. */
export function inHistory(look: ViewLook): boolean {
  return look.at === "log" || look.rev !== undefined;
}

/** Where `commits` go from its own changes into those the trunk already held; none without both. */
export function landedAt(commits: readonly Commit[]): number | undefined {
  const at = commits.findIndex((commit) => commit.landed === true);
  return at > 0 ? at : undefined;
}
