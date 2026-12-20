// What a session's worktree holds over the branch it goes back to, read while
// any part of the page shows something of it.

import { answers } from "./changes.ts";
import type { BranchFile, Work, WorkWatch } from "./work.ts";

export interface Branch {
  /** The branches, or jj's bookmarks, the worktree is on. */
  names: readonly string[];
  files: readonly BranchFile[];
  /** More changed than are listed. */
  truncated: boolean;
  /** What the files' paths start from. */
  root: string;
}

const LOOK = { at: "branch" } as const;

export class BranchWatch {
  /** None until it is read, or when the folder is in no repository. */
  told: Branch | null = null;
  readonly #seen = new Set<() => void>();
  #held = 0;
  #work: WorkWatch | undefined;

  constructor(
    readonly open: () => WorkWatch,
    readonly path: string,
  ) {}

  /** Calls `seen` each time what is told changes; returns a function that stops it. */
  subscribe(seen: () => void): () => void {
    this.#seen.add(seen);
    return () => this.#seen.delete(seen);
  }

  /** Reads it until the function it returns is called. */
  hold(): () => void {
    if (this.#held++ === 0) {
      if (!this.#work) {
        this.#work = this.open();
        this.#work.watch((work) => this.#take(work));
      }
      this.#work.look({ repository: { path: this.path, look: LOOK } });
    }
    let held = true;
    return () => {
      if (held && --this.#held === 0) this.#work?.look({ repository: undefined });
      held = false;
    };
  }

  #take({ repository }: Work): void {
    if (!repository || !answers(repository, this.path, LOOK)) return;
    const { shown, root } = repository;
    const told =
      shown.state === "branch"
        ? {
            names: shown.names,
            files: shown.files,
            truncated: shown.truncated ?? false,
            root: root ?? this.path,
          }
        : null;
    if (JSON.stringify(told) === JSON.stringify(this.told)) return;
    this.told = told;
    for (const seen of this.#seen) seen();
  }
}

/** How many lines `files` add and remove in all. */
export function linesOf(files: readonly BranchFile[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const { lines } of files) {
    added += lines?.added ?? 0;
    removed += lines?.removed ?? 0;
  }
  return { added, removed };
}
