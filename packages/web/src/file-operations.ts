// Copying, moving and trashing what is chosen in a file tree, as fern does:
// the entries marked, or the one selected when none is.

import type { SelectedEntry } from "./file-creation.ts";
import type { FileClipboard } from "./file-clipboard.ts";
import type { FileReply } from "./folders.ts";

/** Puts what `clip` holds into `folder`, telling `progress` how many bytes went, if it can. */
export type TransferEntries = (
  clip: Clip,
  folder: string,
  progress: (bytes: number) => void,
) => Promise<FileReply>;
export type TrashEntries = (paths: string[]) => Promise<FileReply>;

/** What was copied or cut, to be put where it is pasted. */
export interface Clip {
  /** The machine the paths are on. */
  machine: string;
  paths: string[];
  moving: boolean;
}

export interface EntryOperations {
  /** The machine the tree is of. */
  machine: string;
  /** What a machine is called. */
  called(machine: string): string;
  transfer: TransferEntries;
  trash: TrashEntries;
  clipboard: FileClipboard;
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

export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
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
  const kept = (reply.kept ?? []).map(
    (one) => `${baseName(one.path)} stays where it was too: ${one.reason}`,
  );
  const [first] = reply.paths;
  const done =
    first === undefined
      ? failures.length > 0
        ? []
        : [`Nothing ${verb.toLowerCase()}`]
      : [`${verb} ${countedName(reply.paths)} into ${parentOf(first)}`];
  const [head = "", ...rest] = [...done, ...taken, ...failures, ...kept];
  if (first === undefined && failures.length === 0) return `${head}: ${rest.join("; ")}`;
  return [head, ...rest].join("; ");
}

/** What was cut and is still to be moved once `reply` says what moved. */
export function leftToMove(clip: Clip, reply: FileReply): Clip | undefined {
  if (reply.op !== "transferred") return clip;
  const paths = [...reply.skipped, ...(reply.failed ?? []).map((one) => one.path)];
  return paths.length === 0 ? undefined : { ...clip, paths };
}

/** How far a transfer to another machine is. */
export function progressNotice(clip: Clip, bytes: number): string {
  const size =
    bytes < 1e6
      ? `${Math.ceil(bytes / 1e3)} kB`
      : bytes < 1e9
        ? `${(bytes / 1e6).toFixed(1)} MB`
        : `${(bytes / 1e9).toFixed(2)} GB`;
  return `${clip.moving ? "Moving" : "Copying"} ${countedName(clip.paths)}… ${size}`;
}

export function trashNotice(reply: FileReply): string {
  if (reply.op === "refused") return reply.reason;
  if (reply.op !== "trashed") return "The machine did not say what it did";
  const failures = (reply.failed ?? []).map((one) => `${baseName(one.path)}: ${one.reason}`);
  const moved = reply.paths.length === 0 ? [] : [`Moved ${countedName(reply.paths)} to the trash`];
  return [...moved, ...failures].join("; ");
}
