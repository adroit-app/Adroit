// What the machine shows of its work on the `work` stream
// (crates/protocol/src/work.rs), kept up to date while the page looks at it.

import type { Entry } from "./folders.ts";
import type { JsonChannel } from "./sessions.ts";
import { askOnce } from "./settings.ts";

/** What the page looks at. */
export interface Sight {
  /** The folders whose entries it lists, by absolute path. */
  folders: string[];
  /** The workspaces whose worktrees it lists, by absolute path. */
  worktrees?: string[];
  /** The repository it looks into, and at what. */
  repository?: RepositorySight;
  /** What it looks at that extensions add to. */
  subjects?: Subject[];
  /** The kind of client it is, for extensions to narrow what they add to. */
  client?: string;
}

/** What extensions may add to (crates/protocol/src/extension.rs). */
export type Subject =
  | { kind: "machine" }
  | { kind: "workspace"; path: string }
  | { kind: "worktree"; path: string }
  | { kind: "session"; id: string }
  | { kind: "account"; agent: string };

export type Tone = "ok" | "warn" | "fail";

export type View =
  | { as: "text"; text: string }
  | { as: "markdown"; markdown: string }
  | { as: "tree"; items: TreeItem[] }
  | { as: "diff"; patch: string }
  | { as: "sections"; sections: Section[] }
  | GaugesView;

/** Allowances, each a gauge of how much of it is used, and a page that shows more of them. */
export interface GaugesView {
  as: "gauges";
  gauges: Gauge[];
  link?: string;
}

/** How much of an allowance is used (crates/protocol/src/extension.rs). */
export interface Gauge {
  /** What a window may pick it out by. */
  id?: string;
  label: string;
  /** Whole percent used; past 100 once it is passed. */
  percent: number;
  tone?: Tone;
  note?: string;
  /** When it starts again, in milliseconds since the Unix epoch. */
  resets_at?: number;
}

/** One of the views of a `sections` view, under a title of its own. */
export interface Section {
  title: string;
  text?: string;
  view: View;
  /** Shown folded, opened when the user asks. */
  folded?: boolean;
}

/** One item of a tree view, and the items under it. */
export interface TreeItem {
  label: string;
  text?: string;
  /** What choosing it runs. */
  command?: ItemCommand;
  items?: TreeItem[];
  /** An icon before the label, by a name the spec gives. */
  icon?: string;
  /** Short words after the label. */
  badges?: Badge[];
  /** How it stands, at the end of its row. */
  mark?: Mark;
  /** Drawn quieter, as a draft is. */
  muted?: boolean;
  /** A page it leads to, opened beside the page. */
  link?: string;
}

/** A short word after an item's label, in its colour, `#rrggbb`. */
export interface Badge {
  text: string;
  color?: string;
}

/** How an item stands: an icon coloured by `tone`, with `title` said when pointed at. */
export interface Mark {
  icon: string;
  tone?: Tone;
  title?: string;
}

/** A command an extension declares, run with `argument` when an item is chosen. */
export interface ItemCommand {
  id: string;
  argument?: unknown;
}

/** A meter, a section of a subject's details, or a command the window may run. */
export type Contribution =
  | {
      kind: "status";
      id: string;
      title?: string;
      text: string;
      level?: number;
      tone?: Tone;
      note?: string;
      icon?: string;
    }
  | { kind: "details"; id: string; title: string; view: View }
  | { kind: "command"; id: string; title?: string; icon?: string };

/** How a command went (crates/protocol/src/extension.rs). */
export type CommandReply =
  | { op: "done"; message?: string; view?: View; start?: StartOffer }
  | { op: "refused"; reason: string };

/** What a new worktree is made on, resolved by its version-control provider. */
export type Fetched =
  | { kind: "branch"; remote: string; branch: string }
  | { kind: "reference"; remote: string; reference: string }
  | { kind: "revision"; revision: string };

/**
 * A session an extension offers to start: in a new worktree named
 * `worktree` of the repository `cwd` lies in, made on what `from` names.
 */
export interface StartOffer {
  cwd: string;
  worktree: string;
  from?: Fetched;
  /** The first prompt it suggests, for the user to edit before sending. */
  prompt?: string;
}

/**
 * Has `extension` run its command `id` about `subject`, with what the item
 * that offers it gave, asked on the `command` stream `stream`.
 */
export async function runCommand(
  stream: JsonChannel,
  extension: string,
  id: string,
  subject: Subject,
  argument?: unknown,
): Promise<CommandReply> {
  return askOnce<CommandReply>(
    stream,
    argument === undefined ? { extension, id, subject } : { extension, id, subject, argument },
    { op: "refused", reason: "the machine did not answer" },
  );
}

/** Everything one extension adds about one subject. */
export interface Added {
  extension: string;
  subject: Subject;
  contributions: Contribution[];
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
  | { at: "log" }
  /** What the worktree holds over the branch it goes back to, committed or not. */
  | { at: "branch" }
  /** What all that did to one file. */
  | { at: "branch_diff"; change: FileChange };

export type Folder =
  | { state: "listed"; entries: Entry[]; truncated: boolean }
  | { state: "unreadable"; reason: string };

export interface FileChange {
  /** git's letters: two for the worktree (`M `, ` M`, `??`), one for a revision. */
  status: string;
  path: string;
  from?: string;
}

/** A file changed over the branch a worktree goes back to. */
export interface BranchFile extends FileChange {
  /** None where they cannot be counted, as those of a binary file. */
  lines?: { added: number; removed: number };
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
  /** The trunk it goes back to already holds it. */
  landed?: boolean;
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
  | { state: "branch"; names: string[]; files: BranchFile[]; truncated?: boolean }
  | { state: "none" }
  | { state: "unreadable"; reason: string };

/** A repository as the page looks into it. */
export interface Repository {
  path: string;
  /** What the sight looked at, which this answers. */
  look: Look;
  /** The worktree's root; none outside version control. */
  root?: string;
  vcs?: string;
  revision?: Revision;
  shown: Shown;
}

export type WorkChange =
  | { part: "folder"; path: string; folder?: Folder }
  | { part: "repository"; repository?: Repository }
  | { part: "worktrees"; path: string; worktrees?: string[] }
  | ({ part: "added" } & Added);

export type WorkMessage = { op: "patch"; changes: WorkChange[] };

/** The folders shown, by path. */
export type Folders = ReadonlyMap<string, Folder>;

/** What the work stream shows. */
export interface Work {
  folders: Folders;
  /** The worktrees linked to each workspace, by its path; none where none were told. */
  worktrees?: ReadonlyMap<string, readonly string[]>;
  repository?: Repository;
  /** What extensions add, by extension and subject; none when they add nothing. */
  added?: ReadonlyMap<string, Added>;
}

/** What is shown once `message` is applied to what `shown` was. */
export function applyWork(shown: Work, message: WorkMessage): Work {
  const folders = new Map(shown.folders);
  const worktrees = new Map(shown.worktrees);
  const added = new Map(shown.added);
  let repository = shown.repository;
  for (const change of message.changes) {
    if (change.part === "repository") repository = change.repository;
    else if (change.part === "worktrees") {
      if (change.worktrees === undefined) worktrees.delete(change.path);
      else worktrees.set(change.path, change.worktrees);
    } else if (change.part === "added") {
      const { extension, subject, contributions } = change;
      const key = `${extension} ${subjectKey(subject)}`;
      if (contributions.length === 0) added.delete(key);
      else added.set(key, { extension, subject, contributions });
    } else if (change.folder === undefined) folders.delete(change.path);
    else folders.set(change.path, change.folder);
  }
  return {
    folders,
    ...(worktrees.size === 0 ? {} : { worktrees }),
    ...(repository === undefined ? {} : { repository }),
    ...(added.size === 0 ? {} : { added }),
  };
}

/** What the extensions add about `subject`, by extension. */
export function addedAbout(work: Work, subject: Subject): Added[] {
  const key = subjectKey(subject);
  return [...(work.added?.values() ?? [])]
    .filter((one) => subjectKey(one.subject) === key)
    .sort((a, b) => a.extension.localeCompare(b.extension));
}

function subjectKey(subject: Subject): string {
  switch (subject.kind) {
    case "machine":
      return "machine";
    case "workspace":
    case "worktree":
      return `${subject.kind}:${subject.path}`;
    case "session":
      return `session:${subject.id}`;
    case "account":
      return `account:${subject.agent}`;
  }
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
