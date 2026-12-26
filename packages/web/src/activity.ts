// What a session has at work or has had: its subagents, the shells it left
// running, and other work its agent lists, read from the conversation.

import {
  backgroundLine,
  backgroundLines,
  type ChatState,
  type Entry,
  firstLine,
  startedSubagent,
  type Subagent,
  type TerminalView,
  type ToolEntry,
  textOf,
  toolDiffs,
  toolDuration,
  toolNote,
  toolOutput,
} from "@adroit-app/chat-core";
import type { SessionProcess } from "./processes.ts";

/** `ended` is work stopped before it was through, by someone or with its session. */
export type WorkState = "running" | "done" | "failed" | "ended";

export interface Work {
  kind: "subagent" | "shell" | "other";
  id: string;
  name: string;
  /** What it is doing while it runs, or how it ended. */
  says: string | null;
  state: WorkState;
  /** When it started and ended, in ms since the epoch; none when not known. */
  startedAt: number | null;
  endedAt: number | null;
  /** The entry of the conversation that shows it. */
  entry: string | null;
  subagent?: Subagent;
  terminal?: TerminalView;
}

/** The session's work at `now`: what runs first, then what has finished, the latest first. */
export function workOf(state: ChatState, now: number, closed = false): Work[] {
  const listed = new Map<string, Work>();
  const add = (work: Work) => listed.set(`${work.kind} ${work.id}`, work);
  for (const line of backgroundLines(state, now)) {
    if (line.state !== "running") continue;
    const startedAt = line.elapsed === null ? null : now - line.elapsed;
    if (line.type === "subagent") {
      const subagent = state.subagents[line.id];
      if (subagent) add({ ...subagentWork(state, subagent, now), state: "running", startedAt });
    } else if (line.type === "terminal") {
      const terminal = state.terminals[line.id];
      add({
        ...(terminal ? shellWork(state, terminal, now) : unknown("shell", line.id, "Shell")),
        state: "running",
        says: line.doing,
        startedAt,
      });
    } else
      add({
        ...unknown("other", line.id, line.name ?? "Other work"),
        says: line.progress?.summary ?? line.doing,
        startedAt,
      });
  }
  for (const subagent of Object.values(state.subagents))
    if (!listed.has(`subagent ${subagent.sessionId}`)) add(subagentWork(state, subagent, now));
  // A shell the agent waited for is a tool call of the conversation, not work left running.
  for (const entry of state.entries) {
    if (entry.kind !== "background-end" || entry.work.type !== "terminal") continue;
    const terminal = state.terminals[entry.work.id];
    if (!terminal || listed.get(`shell ${terminal.id}`)?.state === "running") continue;
    const ended = shellWork(state, terminal, now);
    add({ ...ended, endedAt: ended.endedAt ?? entry.at?.time ?? null });
  }
  const work = [...listed.values()].map((one) =>
    closed && one.state === "running" ? { ...one, state: "ended" as const, says: null } : one,
  );
  return [
    ...work.filter((one) => one.state === "running"),
    ...work
      .filter((one) => one.state !== "running")
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0)),
  ];
}

const unknown = (kind: Work["kind"], id: string, name: string): Work => ({
  kind,
  id,
  name,
  says: null,
  state: "running",
  startedAt: null,
  endedAt: null,
  entry: null,
});

function subagentWork(state: ChatState, subagent: Subagent, now: number): Work {
  const line = backgroundLine(state, { type: "subagent", id: subagent.sessionId }, now);
  const at = state.entries.find(
    (one) =>
      (one.kind === "tool" && startedSubagent(one) === subagent.sessionId) ||
      (one.kind === "subagent" && one.id === subagent.sessionId),
  );
  const said = [subagent.title, subagent.description].filter(
    (one, index, all) => one && all.indexOf(one) === index,
  );
  return {
    kind: "subagent",
    id: subagent.sessionId,
    name: said.join(" · ") || (at?.kind === "tool" && at.title) || "Subagent",
    says: line?.state === "running" ? line.doing : lastSaid(subagent.entries),
    state: line?.state ?? "running",
    startedAt: subagent.times?.startedAt ?? null,
    endedAt: subagent.times?.endedAt ?? null,
    entry: at?.id ?? null,
    subagent,
  };
}

function lastSaid(entries: readonly Entry[]): string | null {
  const last = entries.findLast((one) => one.kind === "agent");
  return last?.kind === "agent" ? firstLine(textOf(last.content)) || null : null;
}

function shellWork(state: ChatState, terminal: TerminalView, now: number): Work {
  const line = backgroundLine(state, { type: "terminal", id: terminal.id }, now);
  const at = state.entries.find(
    (one) =>
      one.kind === "tool" &&
      one.content.some((part) => part.type === "terminal" && part.terminalId === terminal.id),
  );
  return {
    kind: "shell",
    id: terminal.id,
    name: terminal.command ?? "Shell",
    says: line?.state === "running" ? line.doing : shellEnd(terminal),
    state: stopped(terminal) ? "ended" : (line?.state ?? "running"),
    startedAt: terminal.times?.startedAt ?? null,
    endedAt: terminal.times?.endedAt ?? null,
    entry: at?.id ?? null,
    terminal,
  };
}

const stopped = (terminal: TerminalView) =>
  terminal.ended === "stopped" || terminal.ended === "killed";

function shellEnd(terminal: TerminalView): string | null {
  const last = tail(terminal.output, 1);
  const code = terminal.exitStatus?.exitCode;
  const signal = terminal.exitStatus?.signal;
  const how = stopped(terminal)
    ? "Stopped"
    : signal
      ? `Ended by ${signal}`
      : code
        ? `Exited with ${code}`
        : null;
  return [how, last].filter(Boolean).join(" · ") || null;
}

/** The last `count` lines of `output` with something in them. */
export function tail(output: string, count: number): string {
  return output
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(-count)
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

export interface Step {
  id: string;
  title: string;
  state: WorkState;
  /** Why it failed, or what the agent said it is for. */
  says: string | null;
  ms: number | null;
}

/** What a subagent was given and has done, as its row opens to it. */
export interface SubagentDetail {
  task: string | null;
  steps: Step[];
  /** The files its steps read or wrote, each once, in the order first touched. */
  files: string[];
}

export function subagentDetail(subagent: Subagent, now: number): SubagentDetail {
  const given = subagent.entries.find((one) => one.kind === "session-message");
  const tools = subagent.entries.filter((one): one is ToolEntry => one.kind === "tool");
  const files = new Set(
    tools.flatMap((one) => [
      ...one.locations.map((at) => at.path),
      ...toolDiffs(one).flatMap((diff) => diff.changes.map((change) => change.path)),
    ]),
  );
  return {
    task: given?.kind === "session-message" ? textOf(given.content).trim() || null : null,
    steps: tools.map((one) => ({
      id: one.id,
      title: one.title || one.toolKind,
      state: stepState(one),
      says: one.status === "failed" ? failure(one) : toolNote(one),
      ms: toolDuration(one, now),
    })),
    files: [...files],
  };
}

function stepState(tool: ToolEntry): WorkState {
  switch (tool.status) {
    case "failed":
      return "failed";
    case "completed":
      return "done";
    case "cancelled":
      return "ended";
    default:
      return "running";
  }
}

function failure(tool: ToolEntry): string | null {
  return firstLine((toolOutput(tool)?.text ?? "").trim()) || null;
}

const bare = (command: string) =>
  command
    .replace(/["'\\]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** A shell told to run a command line: its flags, then `-c` and that line. */
const SHELL = /^(?:\S*\/)?(?:ba|da|fi|k|z)?sh(?: -\S+)*? -\w*c (.*)$/;

/**
 * Whether the command line `line` runs `command`: it is that command, or a
 * shell's with the command among those it runs. One that only names it, as in
 * `echo sleep 1` or `sleep 100`, does not.
 */
function runs(line: string, command: string): boolean {
  if (line === command || line.replace(/^\S*\//, "") === command) return true;
  const told = SHELL.exec(line)?.[1];
  if (told === undefined) return false;
  for (let at = told.indexOf(command); at !== -1; at = told.indexOf(command, at + 1)) {
    const before = told.slice(0, at);
    const after = told.slice(at + command.length);
    if (/(?:^|[;&|(])\s*(?:eval\s*)?$/.test(before) && /^\s*(?:$|\d?[<>]|[;&|)])/.test(after))
      return true;
  }
  return false;
}

/**
 * The process that runs the shell `work`: the outermost one whose command
 * line runs its command. None when no process or several do, since ACP
 * names no process for a terminal and a wrong one could be stopped.
 */
export function processOf(
  work: Work,
  processes: readonly SessionProcess[],
): SessionProcess | undefined {
  if (work.kind !== "shell" || work.state !== "running" || !work.terminal?.command)
    return undefined;
  const command = bare(work.terminal.command);
  if (command === "") return undefined;
  const running = processes.filter((one) => runs(bare(one.command), command));
  const pids = new Set(running.map((one) => one.pid));
  const outermost = running.filter((one) => one.parent === undefined || !pids.has(one.parent));
  return outermost.length === 1 ? outermost[0] : undefined;
}
