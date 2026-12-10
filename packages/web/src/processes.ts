import { element } from "./dom.ts";

/** A process a session's agent started. */
export interface SessionProcess {
  pid: number;
  /** When it started, in seconds since the epoch. */
  started: number;
  name: string;
  command: string;
  /** Resident memory, in bytes. */
  memory: number;
}

/** Where a session's processes are read and stopped; each rejects with the reason it failed. */
export interface ProcessSource {
  list(): Promise<SessionProcess[]>;
  stop(process: SessionProcess): Promise<void>;
}

export interface ProcessReading {
  processes: SessionProcess[];
  /** Why the last read or stop failed, while it still holds. */
  error: string | null;
}

const EVERY_MS = 3000;

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Reads `source` at once and on every tick of `every` while `wanted`, until
 * stopped, telling `seen` each reading. A tick waits out a read still
 * pending, and only the read started last is told.
 */
export function pollProcesses(
  source: ProcessSource,
  seen: (reading: ProcessReading) => void,
  every: (run: () => void) => () => void = (run) => {
    const timer = setInterval(run, EVERY_MS);
    return () => clearInterval(timer);
  },
  wanted: () => boolean = () => true,
): { stop(): void; stopProcess(process: SessionProcess): Promise<void> } {
  let stopped = false;
  let processes: SessionProcess[] = [];
  let started = 0;
  let pending = 0;
  const read = async () => {
    const mine = ++started;
    pending += 1;
    try {
      const listed = await source.list();
      if (stopped || mine !== started) return;
      processes = listed;
      seen({ processes, error: null });
    } catch (error) {
      if (stopped || mine !== started) return;
      seen({ processes, error: reason(error) });
    } finally {
      pending -= 1;
    }
  };
  const tick = () => {
    if (pending === 0 && wanted()) void read();
  };
  tick();
  const cancel = every(tick);
  return {
    stop() {
      stopped = true;
      cancel();
    },
    async stopProcess(process) {
      try {
        await source.stop(process);
      } catch (error) {
        if (!stopped) seen({ processes, error: reason(error) });
        return;
      }
      await read();
    },
  };
}

export function memory(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/** The Processes section of the details, read while it is shown. */
export function processesSection(source: ProcessSource): {
  element: HTMLElement;
  show(): void;
  hide(): void;
} {
  const title = element("h3", { className: "details-list-title" }, "Processes");
  const items = element("ul", { className: "details-list-items" });
  const note = element("p", { className: "details-list-note" });
  const section = element(
    "section",
    { className: "details-list details-processes" },
    title,
    items,
    note,
  );
  let poll: ReturnType<typeof pollProcesses> | undefined;
  const draw = ({ processes, error }: ProcessReading) => {
    title.textContent = `Processes (${processes.length})`;
    items.replaceChildren(
      ...processes.map((one) => {
        const stop = element(
          "button",
          {
            className: "button details-process-stop",
            type: "button",
            title: `Ask ${one.name} (${one.pid}) to end`,
          },
          "Stop",
        );
        stop.addEventListener("click", () => {
          stop.disabled = true;
          void poll?.stopProcess(one);
        });
        return element(
          "li",
          { className: "details-process", title: `${one.pid}: ${one.command}` },
          element("span", { className: "details-process-name" }, one.name),
          element("span", { className: "details-process-memory" }, memory(one.memory)),
          stop,
        );
      }),
    );
    note.textContent = error ?? (processes.length === 0 ? "The agent runs nothing else." : "");
    note.hidden = note.textContent === "";
  };
  draw({ processes: [], error: null });
  return {
    element: section,
    show() {
      poll ??= pollProcesses(
        source,
        draw,
        undefined,
        () => !document.hidden && section.closest(".app.no-details") === null,
      );
    },
    hide() {
      poll?.stop();
      poll = undefined;
    },
  };
}
