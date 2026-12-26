// The views one file has: its viewer, Adroit's own editor, and a terminal an
// editor runs in.

import { type Resource, resourceKey } from "./layout.ts";

type FileResource = Extract<Resource, { kind: "file" }>;

/** Which of `open` shows `file` already: its viewer, Adroit's own editor, or one of `editors`, which run on it. */
export function shownFile(
  file: FileResource,
  editors: readonly Resource[],
  open: readonly Resource[],
): Resource | undefined {
  const keys = new Set(open.map(resourceKey));
  const own: Resource = { kind: "edit", machine: file.machine, path: file.path };
  return [file, own, ...editors].find((one) => keys.has(resourceKey(one)));
}

/** What the text typed in Adroit's own editor of the file `resource` shows is held by. */
export function textKey(resource: Resource): string | undefined {
  return resource.kind === "file" || resource.kind === "edit"
    ? resourceKey({ kind: "edit", machine: resource.machine, path: resource.path })
    : undefined;
}

/** The texts of the files no view of `shown` is left of once `gone` are closed. */
export function textsGone(shown: readonly Resource[], gone: readonly Resource[]): string[] {
  const closed = new Set(gone.map(resourceKey));
  const left = new Set(shown.filter((one) => !closed.has(resourceKey(one))).map(textKey));
  return [...new Set(gone.flatMap((one) => textKey(one) ?? []))].filter((key) => !left.has(key));
}
