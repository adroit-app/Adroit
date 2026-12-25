// Looking through the machine's folders on the `file` stream
// (crates/protocol/src/file.rs), to choose the one a session works in.

/** A presentation group on the machine, independent of version control. */
export interface ScratchPlace {
  root: string;
  directory: string;
  temporary: boolean;
}

export interface Entry {
  name: string;
  directory: boolean;
}

export interface FilePlaces {
  roots: string[];
  folders: string[];
  repositories: string[];
  clones: boolean;
  truncated: boolean;
}

export interface FolderOffers {
  paths: string[];
  truncated: boolean;
}

export interface CloneOffer {
  target: string;
  path: string;
}

export type RepositoryChoice =
  | { kind: "query"; title: string; query: string }
  | ({ kind: "clone"; description?: string } & CloneOffer);

export interface RepositoryChoices {
  handled: boolean;
  choices: RepositoryChoice[];
  truncated: boolean;
  problem?: string;
}

export type FileReply =
  | { op: "created"; path: string; directory: boolean }
  | {
      op: "transferred";
      paths: string[];
      skipped: string[];
      failed?: { path: string; reason: string }[];
      /** Those moved to another machine that are still on their own too, and why. */
      kept?: { path: string; reason: string }[];
    }
  | { op: "trashed"; paths: string[]; failed?: { path: string; reason: string }[] }
  | { op: "receiving"; taken: string[]; stage: string }
  | { op: "scratch"; path: string }
  | ({ op: "repository_choices" } & RepositoryChoices)
  | { op: "clone_offer"; repository: CloneOffer | null }
  | { op: "cloning"; terminal: import("./terminals.ts").Terminal }
  | { op: "cloned"; running: boolean; path: string | null }
  | ({ op: "places" } & FilePlaces)
  | { op: "listed"; path: string; parent?: string; entries: Entry[]; truncated: boolean }
  | { op: "repositories"; paths: string[] }
  | { op: "found"; root: string; files: string[]; truncated: boolean }
  | { op: "refused"; reason: string };

/** Lists the folder `path` on the machine, or its user's home folder with none. */
export type ListFolder = (path: string | null, hidden: boolean) => Promise<FileReply>;

/** A folder as the chooser shows it. */
export interface ShownFolder {
  /** Empty when no folder could be listed. */
  path: string;
  parent: string | null;
  /** The folders in it, by name, in the order the machine gave. */
  folders: string[];
  truncated: boolean;
  /** Why the folder asked for is not the one shown. */
  problem: string | null;
}

/**
 * The folder `from` names, else the one above it, as when a name is only
 * partly written, else the home folder.
 */
export async function browse(
  list: ListFolder,
  from: string,
  hidden: boolean,
): Promise<ShownFolder> {
  const written = from.trim();
  const tried = written === "" ? [] : [written, above(written)].filter((path) => path !== null);
  let problem: string | null = null;
  for (const path of [...new Set(tried), null]) {
    const reply = await list(path, hidden);
    if (reply.op !== "listed") {
      problem ??= reply.op === "refused" ? reply.reason : "the machine answered something else";
      continue;
    }
    return {
      path: reply.path,
      parent: reply.parent ?? null,
      folders: reply.entries.filter((entry) => entry.directory).map((entry) => entry.name),
      truncated: reply.truncated,
      problem: path === written || path === above(written) ? null : problem,
    };
  }
  return { path: "", parent: null, folders: [], truncated: false, problem };
}

function above(path: string): string | null {
  const cut = path.replace(/\/+$/, "").lastIndexOf("/");
  return cut < 0 ? null : path.slice(0, cut) || "/";
}

/** The most repositories offered at once; more are reached by typing. */
const OFFERED = 50;

/** The places a folder may be chosen from without walking to it. */
export interface Places {
  /** The folders sessions worked in, the latest first. */
  recent: string[];
  repositories: string[];
  /** How many more repositories match than are offered. */
  more: number;
}

/**
 * The folders `sessions` worked in and the `repositories` ghq keeps, those
 * holding every word of `typed`.
 */
export function places(
  sessions: ReadonlyArray<{ cwd: string; started: number }>,
  repositories: readonly string[],
  typed: string,
): Places {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (path: string) => {
    const lower = path.toLowerCase();
    return words.every((word) => lower.includes(word));
  };
  const recent = [...sessions]
    .sort((a, b) => b.started - a.started)
    .map((session) => session.cwd)
    .filter((cwd, n, all) => all.indexOf(cwd) === n && matches(cwd));
  const matching = repositories.filter(matches);
  return {
    recent,
    repositories: matching.slice(0, OFFERED),
    more: Math.max(0, matching.length - OFFERED),
  };
}
