// What the machine shows of its work on the `work` stream
// (crates/protocol/src/work.rs), kept up to date while the page looks at it.

import type { Entry } from "./folders.ts";
import type { JsonChannel } from "./sessions.ts";

/** What the page looks at. */
export interface Sight {
  /** The folders whose entries it lists, by absolute path. */
  folders: string[];
}

export type Folder =
  | { state: "listed"; entries: Entry[]; truncated: boolean }
  | { state: "unreadable"; reason: string };

export type WorkChange = { part: "folder"; path: string; folder?: Folder };

export type WorkMessage = { op: "patch"; changes: WorkChange[] };

/** The folders shown, by path. */
export type Folders = ReadonlyMap<string, Folder>;

/** What is shown once `message` is applied to what `shown` was. */
export function applyWork(shown: Folders, message: WorkMessage): Folders {
  const next = new Map(shown);
  for (const change of message.changes) {
    if (change.folder === undefined) next.delete(change.path);
    else next.set(change.path, change.folder);
  }
  return next;
}

export interface WorkWatch {
  /** Says what the page looks at now, in place of what it said before. */
  look(sight: Sight): void;
  /** Gives the watch up; nothing more is told. */
  close(): void;
  /** Resolves once the watch is over: with why when it failed, else null. */
  readonly ended: Promise<string | null>;
}

/** Watches the work on `stream`, telling `seen` what is shown after each message. */
export function watchWork(stream: JsonChannel, seen: (folders: Folders) => void): WorkWatch {
  let closed = false;
  let shown: Folders = new Map();
  const watching = async (): Promise<string | null> => {
    try {
      for (;;) {
        const message = await stream.recvJson<WorkMessage>();
        if (closed || message === undefined) return null;
        shown = applyWork(shown, message);
        seen(shown);
      }
    } catch (error) {
      return closed ? null : String(error);
    } finally {
      stream.close();
    }
  };
  const ended = watching();
  return {
    look(sight) {
      if (closed) return;
      // A sight that cannot be sent leaves the stream failed, and the
      // receive above says why.
      stream.sendJson(sight).catch(() => {});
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
