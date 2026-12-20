// What the user asked in a conversation, and what came of each prompt: how
// its work ended, what was answered and which files were changed.

import {
  type ChatState,
  type Entry,
  imagesOf,
  startedSubagent,
  type ToolEntry,
  type TurnEntry,
  type TurnOutcome,
  textOf,
  toolDiffs,
} from "@adroit-app/chat-core";
import type { DiffLine } from "./work.ts";

export interface ChangedFile {
  path: string;
  /** How many lines were added and removed; none when the agent told no patch. */
  added: number | null;
  removed: number | null;
  /** The last entry of the conversation that changed it. */
  entry: string;
  patches: string[];
}

export interface AskedPrompt {
  id: string;
  text: string;
  /** When it was sent, in ms since the epoch; none when not known. */
  at: number | null;
  images: { mimeType: string; data: string }[];
  /** How the work it led to went; none while nothing came of it. */
  outcome: TurnOutcome | null;
  /** Taken into work already under way, which so is not timed as its own. */
  takenIn: boolean;
  /** When the work began; none when not known. */
  startedAt: number | null;
  /** How long the work took in all, in ms; none while it runs or when not known. */
  took: number | null;
  /** Why it failed. */
  failure: string | null;
  /** The last thing the agent said of it. */
  answer: string | null;
  files: ChangedFile[];
}

/** The prompts of `state`'s conversation, in the order they were sent. */
export function askedPrompts(state: ChatState): AskedPrompt[] {
  const asked: AskedPrompt[] = [];
  let entries: Entry[] = [];
  let before: TurnEntry | undefined;
  const through = () => {
    const prompt = asked.at(-1);
    if (prompt) {
      const turns = entries.filter((one): one is TurnEntry => one.kind === "turn");
      Object.assign(prompt, cameOf(state, entries, turns, prompt.takenIn ? before : undefined));
      before = turns.at(-1) ?? before;
    }
    entries = [];
  };
  for (const entry of state.entries) {
    if (entry.kind !== "user") {
      entries.push(entry);
      continue;
    }
    through();
    asked.push({
      id: entry.id,
      text: textOf(entry.content),
      at: entry.at?.time ?? null,
      images: imagesOf(entry.content),
      outcome: null,
      takenIn: entry.takenIn === true,
      startedAt: null,
      took: null,
      failure: null,
      answer: null,
      files: [],
    });
  }
  through();
  return asked;
}

function cameOf(
  state: ChatState,
  entries: readonly Entry[],
  turns: readonly TurnEntry[],
  into: TurnEntry | undefined,
): Partial<AskedPrompt> {
  const last = turns.at(-1) ?? (entries.length > 0 ? into : undefined);
  const spans = turns.map((turn) =>
    typeof turn.times?.startedAt === "number" && typeof turn.times.endedAt === "number"
      ? turn.times.endedAt - turn.times.startedAt
      : null,
  );
  const said = entries.findLast((one) => one.kind === "agent" && textOf(one.content).trim() !== "");
  return {
    outcome: last?.outcome ?? null,
    startedAt: turns[0]?.times?.startedAt ?? null,
    took:
      spans.length === 0 || spans.includes(null)
        ? null
        : spans.reduce<number>((sum, one) => sum + (one ?? 0), 0),
    failure: last?.outcome === "failed" ? (last.error?.summary ?? null) : null,
    answer: said?.kind === "agent" ? textOf(said.content).trim() : null,
    files: changedFiles(state, entries),
  };
}

function changedFiles(state: ChatState, entries: readonly Entry[]): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  const add = (tool: ToolEntry, entry: string) => {
    for (const change of changesOf(tool)) {
      const had = files.get(change.path);
      const sum = (a: number | null | undefined, b: number | null) =>
        a == null && b === null ? null : (a ?? 0) + (b ?? 0);
      files.set(change.path, {
        path: change.path,
        added: sum(had?.added, change.added),
        removed: sum(had?.removed, change.removed),
        entry,
        patches: [...(had?.patches ?? []), ...(change.patch === null ? [] : [change.patch])],
      });
    }
  };
  const counted = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "tool") add(entry, entry.id);
    const id =
      entry.kind === "subagent"
        ? entry.id
        : entry.kind === "tool"
          ? startedSubagent(entry)
          : undefined;
    if (!id || counted.has(id)) continue;
    counted.add(id);
    for (const one of state.subagents[id]?.entries ?? [])
      if (one.kind === "tool") add(one, entry.id);
  }
  return [...files.values()];
}

interface Change {
  path: string;
  patch: string | null;
  added: number | null;
  removed: number | null;
}

// The Chat replaces an entry when it changes, so what was read of one holds.
const read = new WeakMap<ToolEntry, Change[]>();

function changesOf(tool: ToolEntry): Change[] {
  if (tool.status === "failed") return [];
  const known = read.get(tool);
  if (known) return known;
  const changes = toolDiffs(tool).flatMap((diff) =>
    diff.changes
      .filter((change) => change.path !== "")
      .map((change): Change => {
        const patch =
          diff.patch === null || diff.changes.length === 1
            ? diff.patch
            : partOf(diff.patch, change.path);
        const lines = patch === null ? [] : patchLines(patch);
        const count = (kind: DiffLine["kind"]) =>
          patch === null ? null : lines.filter((line) => line.kind === kind).length;
        return { path: change.path, patch, added: count("added"), removed: count("removed") };
      }),
  );
  read.set(tool, changes);
  return changes;
}

/** The part of a patch over several files that is about `path`; none when it has none. */
function partOf(patch: string, path: string): string | null {
  let best: { part: string; length: number } | undefined;
  for (const part of patch.split(/^(?=diff --git )/m)) {
    const [heading = ""] = part.split(/^@@/m, 1);
    for (const [, named = ""] of heading.matchAll(/^(?:\+\+\+|---) (?:[ab]\/)?(.+?)\t?$/gm)) {
      const ends = path === named || path.endsWith(`/${named.replace(/^\//, "")}`);
      if (ends && named.length > (best?.length ?? 0)) best = { part, length: named.length };
    }
  }
  return best?.part ?? null;
}

/** The lines of a patch about one file, its file's names left out. */
export function patchLines(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let old = 0;
  let now = 0;
  for (const text of patch.replace(/\n$/, "").split("\n")) {
    const hunk = /^@@(?: -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@)?/.exec(text);
    // A changed line may itself start as a heading does: only the counts tell.
    if (hunk && old <= 0 && now <= 0) {
      const counted = /^@@ -/.test(text);
      old = counted ? Number(hunk[1] ?? 1) : Number.POSITIVE_INFINITY;
      now = counted ? Number(hunk[2] ?? 1) : Number.POSITIVE_INFINITY;
      lines.push({ kind: "hunk", text });
    } else if (old <= 0 && now <= 0) continue;
    else if (text.startsWith("+")) {
      now--;
      lines.push({ kind: "added", text });
    } else if (text.startsWith("-")) {
      old--;
      lines.push({ kind: "removed", text });
    } else if (!text.startsWith("\\")) {
      old--;
      now--;
      lines.push({ kind: "context", text });
    }
  }
  return lines;
}

/** `markdown` as the words it says, for where it is not drawn. */
export function plainWords(markdown: string): string {
  return markdown
    .replace(/^ {0,3}#{1,6} +/gm, "")
    .replace(/^```.*$\n?/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
