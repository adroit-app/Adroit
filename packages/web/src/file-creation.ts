// Choosing where a file tree makes a new name and shows it afterward.

import type { FileReply } from "./folders.ts";
import { type Folders, mayOpen, plainFolder, stillOpen } from "./work.ts";

export type CreateEntry = (folder: string, name: string, directory: boolean) => Promise<FileReply>;
export interface SelectedEntry {
  path: string;
  directory: boolean;
}

export function creationFolder(root: string, selected?: SelectedEntry): string {
  if (selected === undefined) return root;
  if (selected.directory) return plainFolder(selected.path);
  const cut = selected.path.lastIndexOf("/");
  return cut === 0 ? "/" : cut > 0 ? selected.path.slice(0, cut) : root;
}

export function parentFolders(root: string, path: string): string[] {
  const prefix = root === "/" ? "/" : `${root}/`;
  if (!path.startsWith(prefix)) return [];
  let above = root === "/" ? "" : root;
  return path
    .slice(prefix.length)
    .split("/")
    .slice(0, -1)
    .map((part) => {
      above += `/${part}`;
      return above;
    });
}

export function revealParents(
  root: string,
  path: string,
  opened: ReadonlySet<string>,
): Set<string> | undefined {
  if (!path.startsWith(root === "/" ? "/" : `${root}/`)) return undefined;
  const next = new Set(opened);
  for (const parent of parentFolders(root, path)) {
    if (next.has(parent)) continue;
    if (!mayOpen(next)) return undefined;
    next.add(parent);
  }
  return next;
}

export function keepCreatedParents(
  root: string,
  path: string | undefined,
  opened: ReadonlySet<string>,
  folders: Folders,
): Set<string> {
  const kept = stillOpen(root, opened, folders);
  if (path !== undefined) {
    for (const parent of parentFolders(root, path)) {
      if (opened.has(parent)) kept.add(parent);
    }
  }
  return kept;
}
