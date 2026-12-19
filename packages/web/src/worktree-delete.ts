// Deleting a worktree from the tree: what is asked first.

import { closesAny, counted } from "./close-all.ts";
import type { Asked } from "./machine-add.ts";
import type { Closable } from "./tree-rows.ts";

/** What deleting the worktree called `name`, with what `closes` names running in it, asks first. */
export function deleteWorktreeAsked(name: string, closes: Closable): Asked {
  return {
    title: `Delete ${name}`,
    body: [
      ...(closesAny(closes) ? [`This closes ${counted(closes)} first.`] : []),
      "The worktree's folder is deleted, with every file in it that is not committed. Its branch and commits stay.",
    ].join(" "),
    go: "Delete",
    risk: "danger",
  };
}
