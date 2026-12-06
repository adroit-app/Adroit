// What the machine shows of its work on the `work` stream
// (crates/protocol/src/work.rs), kept up to date while the page looks at it.

import type { Entry } from "./folders.ts";
import type { JsonChannel } from "./sessions.ts";

/** What the page looks at. */
export interface Sight {
  /** The folders whose entries it lists, by absolute path. */
  folders: string[];
  /** The repository it looks into, and at what. */
  repository?: RepositorySight;
}

/** What the page looks at in the repository holding `path`. */
export interface RepositorySight {
  path: string;
  look: Look;
}

/** The files a revision changed, one file's diff in it, or the history; no `rev` is what is being worked on. */
export type Look =
  | { at: "files"; rev?: string }
  | { at: "diff"; rev?: string; change: FileChange }
  | { at: "log" };

export type Folder =
  | { state: "listed"; entries: Entry[]; truncated: boolean }
  | { state: "unreadable"; reason: string };

export interface FileChange {
  /** git's letters: two for the worktree (`M `, ` M`, `??`), one for a revision. */
  status: string;
  path: string;
  from?: string;
}

export type DiffKind = "file" | "hunk" | "added" | "removed" | "context";

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

export interface Commit {
  id: string;
  short: string;
  subject: string;
  when: string;
  node: string;
  parents: string[];
  current: boolean;
  empty: boolean;
  conflict: boolean;
  bookmarks?: string[];
}

export interface Revision {
  id: string;
  short: string;
  description: string;
}

export type Shown =
  | { state: "files"; changes: FileChange[]; truncated?: boolean }
  | { state: "diff"; lines: DiffLine[] }
  | { state: "log"; commits: Commit[] }
  | { state: "none" }
  | { state: "unreadable"; reason: string };

/** A repository as the page looks into it. */
export interface Repository {
  path: string;
  /** What the sight looked at, which this answers. */
  look: Look;
  /** The worktree's root; none outside version control. */
  root?: string;
  vcs?: "git" | "jj";
  revision?: Revision;
  shown: Shown;
}

export type WorkChange =
  | { part: "folder"; path: string; folder?: Folder }
  | { part: "repository"; repository?: Repository };

export type WorkMessage = { op: "patch"; changes: WorkChange[] };

/** The folders shown, by path. */
export type Folders = ReadonlyMap<string, Folder>;

/** What the work stream shows. */
export interface Work {
  folders: Folders;
  repository?: Repository;
}

/** What is shown once `message` is applied to what `shown` was. */
export function applyWork(shown: Work, message: WorkMessage): Work {
  const folders = new Map(shown.folders);
  let repository = shown.repository;
  for (const change of message.changes) {
    if (change.part === "repository") repository = change.repository;
    else if (change.folder === undefined) folders.delete(change.path);
    else folders.set(change.path, change.folder);
  }
  return repository === undefined ? { folders } : { folders, repository };
}

export interface WorkWatch {
  /**
   * Says what the page looks at now: each part given replaces what was said
   * of it before, and the parts left out stay as they were.
   */
  look(part: Partial<Sight>): void;
  /** Tells `seen` what is shown after each message, until the returned function is called. */
  watch(seen: (work: Work) => void): () => void;
  /** Gives the watch up; nothing more is told. */
  close(): void;
  /** Resolves once the watch is over: with why when it failed, else null. */
  readonly ended: Promise<string | null>;
}

/**
 * Watches the work on `stream`. Several parts of a page may look through
 * one watch, as each sight the machine is sent replaces the last.
 */
export function watchWork(stream: JsonChannel): WorkWatch {
  let closed = false;
  let shown: Work = { folders: new Map() };
  let sight: Sight = { folders: [] };
  const watchers = new Set<(work: Work) => void>();
  const watching = async (): Promise<string | null> => {
    try {
      for (;;) {
        const message = await stream.recvJson<WorkMessage>();
        if (closed || message === undefined) return null;
        shown = applyWork(shown, message);
        for (const seen of [...watchers]) seen(shown);
      }
    } catch (error) {
      return closed ? null : String(error);
    } finally {
      stream.close();
    }
  };
  const ended = watching();
  return {
    look(part) {
      if (closed) return;
      sight = { ...sight, ...part };
      if (sight.repository === undefined) delete sight.repository;
      // A sight that cannot be sent leaves the stream failed, and the
      // receive above says why.
      stream.sendJson(sight).catch(() => {});
    },
    watch(seen) {
      watchers.add(seen);
      return () => watchers.delete(seen);
    },
    close() {
      closed = true;
      stream.close();
    },
    ended,
  };
}

/** One row of a file tree: an entry, or a note on the folder above it. */
export interface TreeRow {
  path: string;
  name: string;
  depth: number;
  directory: boolean;
  open: boolean;
  /** Not an entry: why the folder shows no entries, or that it shows only some. */
  note?: true;
}

/** The rows of the tree of `root`, each folder in `open` with its entries under it. */
export function treeRows(root: string, open: ReadonlySet<string>, folders: Folders): TreeRow[] {
  const rows: TreeRow[] = [];
  const note = (path: string, name: string, depth: number) =>
    rows.push({ path, name, depth, directory: false, open: false, note: true });
  const walk = (folder: string, depth: number) => {
    const read = folders.get(folder);
    if (read === undefined) return note(folder, "Loading…", depth);
    if (read.state === "unreadable") return note(folder, read.reason, depth);
    for (const entry of read.entries) {
      const path = `${folder.replace(/\/$/, "")}/${entry.name}`;
      const opened = entry.directory && open.has(path);
      rows.push({ path, name: entry.name, depth, directory: entry.directory, open: opened });
      if (opened) walk(path, depth + 1);
    }
    if (read.truncated) note(folder, "More not shown", depth);
  };
  walk(root, 0);
  return rows;
}

/**
 * The folders of `open` under `root` that are still there: a folder the one
 * above it no longer lists is left out, with every folder opened under it.
 * One whose folder above is not read yet, cannot be read, or lists only some
 * of its entries is kept, as nothing says it is gone.
 */
export function stillOpen(root: string, open: ReadonlySet<string>, folders: Folders): Set<string> {
  const kept = new Set<string>();
  // Sorted, a folder comes before every folder under it.
  for (const path of [...open].sort()) {
    const cut = path.lastIndexOf("/");
    const above = cut === 0 ? "/" : path.slice(0, cut);
    if (above !== root && !kept.has(above)) continue;
    const read = folders.get(above);
    const gone =
      read?.state === "listed" &&
      !read.truncated &&
      !read.entries.some((entry) => entry.directory && entry.name === path.slice(cut + 1));
    if (!gone) kept.add(path);
  }
  return kept;
}

/** The most folders one sight lists, as the machine bounds it. */
export const MAX_FOLDERS = 64;

/** Whether another folder may be opened beside `open` and the root. */
export function mayOpen(open: ReadonlySet<string>): boolean {
  return open.size + 2 <= MAX_FOLDERS;
}

/** `path` with no slash at its end, as the tree names folders; `/` stays. */
export function plainFolder(path: string): string {
  return path.replace(/\/+$/, "") || "/";
}
