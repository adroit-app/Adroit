// The processes a session's agent started: reading and stopping them, and the
// tree they make.

/** A process a session's agent started. */
export interface SessionProcess {
  pid: number;
  /** When it started, in seconds since the epoch. */
  started: number;
  name: string;
  command: string;
  /** Resident memory, in bytes. */
  memory: number;
  /** The process that started it; one not listed is the agent. Untold by an older machine. */
  parent?: number;
  /** The processor time used since it started, in ms, over every core. */
  cpu_time?: number;
}

/** What is read of a process only once it is looked at. */
export interface ProcessDetails {
  folder?: string;
  ports: number[];
}

export interface StopHow {
  /** End it at once, rather than ask it to. */
  force?: boolean;
  /** Stop what it started as well. */
  withChildren?: boolean;
}

/** Where a session's processes are read and stopped; each rejects with the reason it failed. */
export interface ProcessSource {
  list(): Promise<SessionProcess[]>;
  stop(process: SessionProcess, how?: StopHow): Promise<void>;
  details?(process: SessionProcess): Promise<ProcessDetails>;
  /** Where a port of the machine is reached from here; none when it is not. */
  address?(port: number): string | undefined;
  /** Opens an address of the machine's own in the system's browser, where links open in tabs. */
  browse?(url: string): void;
}

export interface ProcessReading {
  processes: SessionProcess[];
  /** The share of one core each used since the reading before, by `processKey`; none at first. */
  shares: ReadonlyMap<string, number>;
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
  clock: () => number = () => performance.now(),
): { stop(): void; stopProcess(process: SessionProcess, how?: StopHow): Promise<void> } {
  let stopped = false;
  let processes: SessionProcess[] = [];
  let shares: ReadonlyMap<string, number> = new Map();
  let readAt = 0;
  let started = 0;
  let pending = 0;
  const read = async () => {
    const mine = ++started;
    pending += 1;
    try {
      const listed = await source.list();
      if (stopped || mine !== started) return;
      const at = clock();
      shares = cpuShares(processes, listed, at - readAt);
      processes = listed;
      readAt = at;
      seen({ processes, shares, error: null });
    } catch (error) {
      if (stopped || mine !== started) return;
      seen({ processes, shares, error: reason(error) });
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
    async stopProcess(process, how) {
      try {
        await source.stop(process, how);
      } catch (error) {
        if (!stopped) seen({ processes, shares, error: reason(error) });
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

/** Names one process for as long as it runs: a pid alone is reused. */
export function processKey(process: SessionProcess): string {
  return `${process.pid}:${process.started}`;
}

/** The share of one core each of `now` used over the `ms` since `before`. */
export function cpuShares(
  before: readonly SessionProcess[],
  now: readonly SessionProcess[],
  ms: number,
): Map<string, number> {
  const used = new Map(before.map((one) => [processKey(one), one.cpu_time]));
  const shares = new Map<string, number>();
  for (const one of now) {
    const was = used.get(processKey(one));
    if (was === undefined || one.cpu_time === undefined || ms <= 0) continue;
    shares.set(processKey(one), Math.max(0, one.cpu_time - was) / ms);
  }
  return shares;
}

export interface ProcessNode {
  process: SessionProcess;
  children: ProcessNode[];
}

/** `processes` as the tree they make: each under the one that started it. */
export function processTree(processes: readonly SessionProcess[]): ProcessNode[] {
  const nodes = new Map(
    processes.map((process): [number, ProcessNode] => [process.pid, { process, children: [] }]),
  );
  const roots: ProcessNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.process.parent;
    const above = parent === undefined ? undefined : nodes.get(parent);
    (above && above !== node ? above.children : roots).push(node);
  }
  return roots;
}

/** How many processes stand under `node`, at any depth. */
export function under(node: ProcessNode): number {
  return node.children.reduce((sum, child) => sum + 1 + under(child), 0);
}
