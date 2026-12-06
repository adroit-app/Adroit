// Looking through the machine's folders on the `file` stream
// (crates/protocol/src/file.rs), to choose the one a session works in.

export interface Entry {
  name: string;
  directory: boolean;
}

export type FileReply =
  | { op: "listed"; path: string; parent?: string; entries: Entry[]; truncated: boolean }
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
    if (reply.op === "refused") {
      problem ??= reply.reason;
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
