// The terminals and editors each environment's part of the tree lists: an
// editor is listed with the file it edits, wherever it runs, and Adroit's own
// beside those that run in a terminal.

import { OWN } from "./editors.ts";
import type { ScratchPlace } from "./folders.ts";
import type { Resource } from "./layout.ts";
import type { Terminal } from "./terminals.ts";
import { baseName } from "./tree-rows.ts";

/** One environment, as the page knows it. */
export interface Environment {
  key: string;
  terminals: readonly Terminal[];
  /** The folders of the worktrees known of it, each with its workspace. */
  worktrees: readonly { workspace: string; worktree: string; scratch?: ScratchPlace }[];
}

/** A terminal or an editor the tree lists in an environment. */
export interface Listed extends Terminal {
  /** The environment its program runs in, or whose file Adroit's own editor holds. */
  host: string;
  /** What the content shows it as. */
  resource: Resource;
}

/** What the tree lists for each of `environments`, by its key, with `edited` open in Adroit's own editor. */
export function listedPrograms(
  environments: readonly Environment[],
  edited: readonly { machine: string; path: string }[],
): Map<string, Listed[]> {
  const listed = new Map<string, Listed[]>(environments.map((one) => [one.key, []]));
  const within = (key: string, path: string): Partial<Terminal> => {
    const known = environments.find((one) => one.key === key)?.worktrees ?? [];
    const found = known
      .filter(({ worktree }) => path.startsWith(`${worktree.replace(/\/$/, "")}/`))
      .sort((a, b) => b.worktree.length - a.worktree.length)[0];
    const cwd = path.slice(0, path.lastIndexOf("/")) || "/";
    return { cwd, ...(found ?? { workspace: cwd, worktree: cwd }) };
  };
  for (const { key, terminals } of environments)
    for (const terminal of terminals) {
      const { editing } = terminal;
      const one: Listed = {
        ...terminal,
        host: key,
        resource: { kind: "terminal", machine: key, id: terminal.id },
        ...(editing ? { editor: editing.editor, title: baseName(editing.path) } : {}),
      };
      const there = editing?.machine === undefined ? undefined : listed.get(editing.machine);
      if (editing && there) there.push({ ...one, ...within(editing.machine ?? "", editing.path) });
      else listed.get(key)?.push(one);
    }
  for (const { machine, path } of edited)
    listed.get(machine)?.push({
      id: `edit:${path}`,
      title: baseName(path),
      running: true,
      rows: 0,
      cols: 0,
      cwd: null,
      ...within(machine, path),
      editor: OWN.name,
      host: machine,
      resource: { kind: "edit", machine, path },
    });
  return listed;
}
