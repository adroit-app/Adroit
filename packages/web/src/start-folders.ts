// The folders the start form's "Starts in" field offers under it, as
// Adroit Chat's start form offers them: scratch, the folders sessions started
// in lately, and after a typed path the folders that complete it.

import type { Entry } from "./folders.ts";

/** A folder a session started in lately, with the agent that started there last, if one did. */
export interface RecentFolder {
  path: string;
  agent: string | null;
}

/** A folder offered under the field. */
export interface FolderOption {
  kind: "scratch" | "recent" | "completion";
  /** The folder; empty for scratch. */
  path: string;
  name: string;
  /** The folder it is in, written from home. */
  parent: string;
  agent: string | null;
}

interface StartedSession {
  cwd: string;
  started: number;
  agent: string;
  workspace: string;
  worktree: string;
  scratch?: unknown;
}

/**
 * The folders `sessions` started in, the latest first, each once. A session
 * in a worktree of its own offers its project, where a draft makes worktrees
 * from; one that worked in scratch offers nothing, as scratch is offered apart.
 */
export function recentFolders(
  sessions: readonly StartedSession[],
  scratch: string | null,
): RecentFolder[] {
  const scratchRoot = scratch === null ? null : trimmed(scratch);
  const seen = new Set<string>();
  const folders: RecentFolder[] = [];
  for (const session of [...sessions].sort((a, b) => b.started - a.started)) {
    if (session.scratch !== undefined) continue;
    const path = trimmed(session.worktree === session.workspace ? session.cwd : session.workspace);
    if (scratchRoot !== null && (path === scratchRoot || path.startsWith(`${scratchRoot}/`))) {
      continue;
    }
    if (seen.has(path)) continue;
    seen.add(path);
    folders.push({ path, agent: session.agent || null });
  }
  return folders;
}

const SCRATCH = "Scratch";

/**
 * What the field offers: scratch, then the folders used lately, narrowed by
 * what is typed in their name or path, and after a typed path the folders
 * that complete it.
 */
export function folderOptions(options: {
  recent: readonly RecentFolder[];
  completions: readonly string[];
  typed: string;
  home: string | null;
}): FolderOption[] {
  const { home } = options;
  const typed = options.typed.trim();
  const name = typed.toLowerCase();
  const wanted = startsIn(typed, home).toLowerCase();
  const shown: FolderOption[] = [];
  if (!typed || (!isPath(typed) && SCRATCH.toLowerCase().includes(name))) {
    shown.push({ kind: "scratch", path: "", name: SCRATCH, parent: "", agent: null });
  }
  const seen = new Set<string>();
  for (const folder of options.recent) {
    seen.add(folder.path);
    const named = folderName(folder.path);
    const matches = isPath(typed)
      ? folder.path.toLowerCase().startsWith(wanted)
      : !typed || folder.path.toLowerCase().includes(name) || named.toLowerCase().includes(name);
    if (!matches) continue;
    shown.push({
      kind: "recent",
      path: folder.path,
      name: named,
      parent: folderParent(folder.path, home),
      agent: folder.agent,
    });
  }
  if (isPath(typed)) {
    for (const path of options.completions) {
      if (seen.has(trimmed(path))) continue;
      shown.push({
        kind: "completion",
        path,
        name: folderName(path),
        parent: folderParent(path, home),
        agent: null,
      });
    }
  }
  return shown;
}

/** What is typed names a folder by its path rather than filtering by name. */
export function isPath(typed: string): boolean {
  const t = typed.trim();
  return t.startsWith("/") || t.startsWith("~");
}

/**
 * The folder to list to complete `typed`, and the start of the name written
 * after it; none for a name, or for a path from home before home is known.
 */
export function completing(
  typed: string,
  home: string | null,
): { folder: string; prefix: string } | null {
  const t = typed.trim();
  if (!isPath(t)) return null;
  const full = expandHome(t, home);
  if (!full.startsWith("/")) return null;
  const cut = full.lastIndexOf("/");
  return { folder: full.slice(0, cut) || "/", prefix: full.slice(cut + 1) };
}

/**
 * The folders in `folder` whose names start with `prefix`, each a path
 * ending in `/` so that taking one goes on into it. Hidden folders wait for
 * a written dot.
 */
export function completions(folder: string, entries: readonly Entry[], prefix: string): string[] {
  const base = folder === "/" ? "" : folder;
  const lower = prefix.toLowerCase();
  return entries
    .filter(
      (entry) =>
        entry.directory &&
        entry.name.toLowerCase().startsWith(lower) &&
        (prefix.startsWith(".") || !entry.name.startsWith(".")),
    )
    .map((entry) => `${base}/${entry.name}/`);
}

/** The folder a typed path names: from home, and without a trailing slash. */
export function startsIn(typed: string, home: string | null): string {
  return trimmed(expandHome(typed.trim(), home));
}

/** The option `step` (1 down, -1 up) moves to from `current` among `length`, round at either end; -1 for none. */
export function nextOption(current: number, step: 1 | -1, length: number): number {
  if (length === 0) return -1;
  if (current < 0) return step === 1 ? 0 : length - 1;
  return (current + step + length) % length;
}

/** `path` written from `~` when it is in `home`. */
export function homePath(path: string, home: string | null): string {
  if (!home) return path;
  if (path === home) return "~";
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

function expandHome(path: string, home: string | null): string {
  if (!home) return path;
  if (path === "~") return home;
  return path.startsWith("~/") ? `${home}${path.slice(1)}` : path;
}

function trimmed(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function folderName(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? path;
}

function folderParent(path: string, home: string | null): string {
  const full = trimmed(path);
  const cut = full.lastIndexOf("/");
  return homePath(cut > 0 ? full.slice(0, cut) : "/", home);
}
