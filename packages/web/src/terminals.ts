// The machine's `terminals` stream, independent of each terminal attachment.
import type { ScratchPlace } from "./folders.ts";
import { keepWatch } from "./kept-watch.ts";
import type { JsonChannel } from "./sessions.ts";

export interface Terminal {
  scratch?: ScratchPlace;
  id: string;
  cwd: string | null;
  /** What it was opened for, as whoever opened it said. */
  name?: string;
  title: string | null;
  /** The program in front in it now: its shell, or what the shell runs. */
  program?: string;
  workspace?: string | null;
  worktree?: string | null;
  /** The code of the conversation it was opened from. */
  session?: string;
  running: boolean;
  /** The file an editor's was opened for, and the machine that is on when it is another. */
  editing?: { editor: string; machine?: string; path: string };
  /** The editor the tree lists it as, by its name, such as `Neovim`. */
  editor?: string;
  /** Where the page shows it, when that is not in the environment the tree lists it in. */
  address?: string;
  rows: number;
  cols: number;
}
export type TerminalsReply =
  | { op: "terminals"; terminals: Terminal[] }
  | { op: "started"; terminal: Terminal }
  | { op: "stopped"; id: string }
  | { op: "busy"; id: string; program?: string }
  | { op: "refused"; reason: string };
export interface TerminalsWatch {
  close(): void;
  readonly ended: Promise<string | null>;
}

export function terminalId(hash: string): string | undefined {
  const id = /^#\/terminal\/([^/]+)$/.exec(hash)?.[1];
  if (id === undefined) return;
  try {
    return decodeURIComponent(id);
  } catch {
    return;
  }
}
export function terminalName(terminal: Terminal): string {
  return terminal.name?.trim() || terminal.title?.trim() || terminal.program?.trim() || "Terminal";
}

/**
 * Those of the terminals `shown` that are over, as the machine lists them.
 * `started` are those this page started that no list has held yet: a list made
 * before one started leaves it out.
 */
export function terminalsOver(
  shown: readonly string[],
  listed: readonly Terminal[],
  started: ReadonlySet<string>,
): string[] {
  return shown.filter((id) => {
    const one = listed.find((terminal) => terminal.id === id);
    return one ? !one.running : !started.has(id);
  });
}

/** Whether views closed on their own lead from the address `from` to `to`, each to the next as `closedTo` tells. */
export function ledTo(closedTo: ReadonlyMap<string, string>, from: string, to: string): boolean {
  const passed = new Set<string>();
  for (let at: string | undefined = from; at !== undefined; at = closedTo.get(at)) {
    if (at === to) return true;
    if (passed.has(at)) return false;
    passed.add(at);
  }
  return false;
}

export function watchTerminals(
  stream: JsonChannel,
  seen: (terminals: Terminal[]) => void,
): TerminalsWatch {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    stream.close();
  };
  const ended = (async () => {
    try {
      await stream.sendJson({ op: "watch" });
      while (!closed) {
        const reply = await stream.recvJson<TerminalsReply>();
        if (closed || reply === undefined) return null;
        if (reply.op === "refused") return reply.reason;
        if (reply.op === "terminals") seen(reply.terminals);
      }
      return null;
    } catch (error) {
      return closed ? null : String(error);
    } finally {
      close();
    }
  })();
  return { close, ended };
}

/** Keep the machine's list current even when just its watch is refused. */
export function keepTerminals(
  open: () => JsonChannel,
  seen: (terminals: Terminal[]) => void,
  issue: (reason?: string) => void,
  wait?: (ms: number, signal: AbortSignal) => Promise<void>,
): TerminalsWatch {
  return keepWatch(
    (arrived) =>
      watchTerminals(open(), (listed) => {
        arrived();
        seen(listed);
      }),
    issue,
    "The terminal list ended; linking it again",
    wait,
  );
}
