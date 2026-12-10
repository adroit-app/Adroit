// Copying, moving and trashing what is chosen in a file tree, as fern does:
// the entries marked, or the one selected when none is.

import type { SelectedEntry } from "./file-creation.ts";
import type { FileReply } from "./folders.ts";

export type TransferEntries = (
  paths: string[],
  folder: string,
  moving: boolean,
) => Promise<FileReply>;
export type TrashEntries = (paths: string[]) => Promise<FileReply>;

/** What was copied or cut, to be put where it is pasted. */
export interface Clip {
  paths: string[];
  moving: boolean;
}

/** Where a machine's trees keep what was copied or cut, shared among them. */
export interface ClipHolder {
  clip?: Clip;
}

export interface EntryOperations {
  transfer: TransferEntries;
  trash: TrashEntries;
  held: ClipHolder;
}

export function chosenPaths(marked: ReadonlySet<string>, selected?: SelectedEntry): string[] {
  if (marked.size > 0) return [...marked];
  return selected === undefined ? [] : [selected.path];
}

export function toggledMark(marked: ReadonlySet<string>, path: string): Set<string> {
  const next = new Set(marked);
  if (!next.delete(path)) next.add(path);
  return next;
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const parentOf = (path: string) => {
  const cut = path.lastIndexOf("/");
  return cut <= 0 ? "/" : path.slice(0, cut);
};
/** The one of `paths` by its name, or how many there are. */
export function countedName(paths: readonly string[]): string {
  const [only] = paths;
  return paths.length === 1 && only !== undefined ? baseName(only) : `${paths.length}`;
}

export function transferNotice(reply: FileReply, moving: boolean): string {
  if (reply.op === "refused") return reply.reason;
  if (reply.op !== "transferred") return "The machine did not say what it did";
  const verb = moving ? "Moved" : "Copied";
  const taken =
    reply.skipped.length === 0
      ? []
      : [
          `${reply.skipped.map(baseName).join(", ")} ${reply.skipped.length === 1 ? "is" : "are"} taken there already`,
        ];
  const failures = (reply.failed ?? []).map((one) => `${baseName(one.path)}: ${one.reason}`);
  const [first] = reply.paths;
  const done =
    first === undefined
      ? failures.length > 0
        ? []
        : [`Nothing ${verb.toLowerCase()}`]
      : [`${verb} ${countedName(reply.paths)} into ${parentOf(first)}`];
  const [head = "", ...rest] = [...done, ...taken, ...failures];
  if (first === undefined && failures.length === 0) return `${head}: ${rest.join("; ")}`;
  return [head, ...rest].join("; ");
}

/** What was cut and is still to be moved once `reply` says what moved. */
export function leftToMove(clip: Clip, reply: FileReply): Clip | undefined {
  if (reply.op !== "transferred") return clip;
  const paths = [...reply.skipped, ...(reply.failed ?? []).map((one) => one.path)];
  return paths.length === 0 ? undefined : { paths, moving: true };
}

export function trashNotice(reply: FileReply): string {
  if (reply.op === "refused") return reply.reason;
  if (reply.op !== "trashed") return "The machine did not say what it did";
  const failures = (reply.failed ?? []).map((one) => `${baseName(one.path)}: ${one.reason}`);
  const moved = reply.paths.length === 0 ? [] : [`Moved ${countedName(reply.paths)} to the trash`];
  return [...moved, ...failures].join("; ");
}
