import { describe, expect, it } from "vitest";
import {
  cpuShares,
  memory,
  type ProcessReading,
  pollProcesses,
  processTree,
  type SessionProcess,
  under,
} from "./processes.ts";

const node: SessionProcess = {
  pid: 104,
  started: 1_796_781_600,
  name: "node",
  command: "node server.js",
  memory: 52_428_800,
};

function fakeTimer() {
  const runs: (() => void)[] = [];
  return {
    every: (run: () => void) => {
      runs.push(run);
      return () => {
        runs.splice(runs.indexOf(run), 1);
      };
    },
    tick: () => {
      for (const run of [...runs]) run();
    },
    running: () => runs.length,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("pollProcesses", () => {
  it("reads at once and again on each tick until stopped", async () => {
    const timer = fakeTimer();
    let listed = [node];
    const seen: ProcessReading[] = [];
    const poll = pollProcesses(
      { list: async () => listed, stop: async () => {} },
      (reading) => seen.push(reading),
      timer.every,
    );
    await settle();
    expect(seen.at(-1)).toMatchObject({ processes: [node], error: null });
    listed = [];
    timer.tick();
    await settle();
    expect(seen.at(-1)).toMatchObject({ processes: [], error: null });
    poll.stop();
    expect(timer.running()).toBe(0);
  });

  it("keeps the last list and says why a read failed", async () => {
    const timer = fakeTimer();
    let fail = false;
    const seen: ProcessReading[] = [];
    pollProcesses(
      {
        list: async () => {
          if (fail) throw new Error("there is no running session s1");
          return [node];
        },
        stop: async () => {},
      },
      (reading) => seen.push(reading),
      timer.every,
    );
    await settle();
    fail = true;
    timer.tick();
    await settle();
    expect(seen.at(-1)).toMatchObject({
      processes: [node],
      error: "there is no running session s1",
    });
  });

  it("stops a process and reads the list again", async () => {
    const timer = fakeTimer();
    const stopped: SessionProcess[] = [];
    const seen: ProcessReading[] = [];
    const poll = pollProcesses(
      {
        list: async () => (stopped.length === 0 ? [node] : []),
        stop: async (one) => {
          stopped.push(one);
        },
      },
      (reading) => seen.push(reading),
      timer.every,
    );
    await settle();
    await poll.stopProcess(node);
    await settle();
    expect(stopped).toEqual([node]);
    expect(seen.at(-1)).toMatchObject({ processes: [], error: null });
  });

  it("drops a read that arrives after it was stopped", async () => {
    const timer = fakeTimer();
    const seen: ProcessReading[] = [];
    const poll = pollProcesses(
      { list: async () => [node], stop: async () => {} },
      (reading) => seen.push(reading),
      timer.every,
    );
    poll.stop();
    await settle();
    expect(seen).toEqual([]);
  });
});

describe("pollProcesses while reads are slow or not wanted", () => {
  it("reads once at a time, and keeps only the latest read's list", async () => {
    const timer = fakeTimer();
    const replies: ((listed: SessionProcess[]) => void)[] = [];
    const seen: ProcessReading[] = [];
    const poll = pollProcesses(
      {
        list: () => new Promise((resolve) => replies.push(resolve)),
        stop: async () => {},
      },
      (reading) => seen.push(reading),
      timer.every,
    );
    timer.tick();
    expect(replies).toHaveLength(1);
    const stopped = poll.stopProcess(node);
    await settle();
    expect(replies).toHaveLength(2);
    replies[1]?.([]);
    await stopped;
    replies[0]?.([node]);
    await settle();
    expect(seen).toMatchObject([{ processes: [], error: null }]);
    expect(seen).toHaveLength(1);
  });

  it("reads nothing while it is not wanted", async () => {
    const timer = fakeTimer();
    let wanted = false;
    let reads = 0;
    pollProcesses(
      {
        list: async () => {
          reads += 1;
          return [];
        },
        stop: async () => {},
      },
      () => {},
      timer.every,
      () => wanted,
    );
    timer.tick();
    await settle();
    expect(reads).toBe(0);
    wanted = true;
    timer.tick();
    await settle();
    expect(reads).toBe(1);
  });
});

describe("memory", () => {
  it("reads in the unit that keeps it short", () => {
    expect(memory(512)).toBe("512 B");
    expect(memory(52_428_800)).toBe("50.0 MB");
    expect(memory(3 * 1024 ** 3)).toBe("3.0 GB");
  });
});

describe("how busy a process is", () => {
  const using = (cpu_time: number, over: Partial<SessionProcess> = {}) => ({
    ...node,
    cpu_time,
    ...over,
  });

  it("is the processor time used between two readings over the time between them", () => {
    expect(cpuShares([using(1000)], [using(1600)], 3000)).toEqual(
      new Map([["104:1796781600", 0.2]]),
    );
    expect(cpuShares([using(0)], [using(6000)], 3000).get("104:1796781600")).toBe(2);
  });

  it("is not told at the first reading, of another process under the same pid, or by an older machine", () => {
    expect(cpuShares([], [using(1600)], 3000).size).toBe(0);
    expect(cpuShares([using(9000, { started: 1 })], [using(10)], 3000).size).toBe(0);
    expect(cpuShares([node], [node], 3000).size).toBe(0);
  });

  it("is told with each reading after the first", async () => {
    const timer = fakeTimer();
    const seen: ProcessReading[] = [];
    let now = 0;
    let used = 0;
    pollProcesses(
      { list: async () => [using(used)], stop: async () => {} },
      (reading) => seen.push(reading),
      timer.every,
      undefined,
      () => now,
    );
    await settle();
    expect(seen[0]?.shares.size).toBe(0);
    now = 2000;
    used = 500;
    timer.tick();
    await settle();
    expect([...(seen[1]?.shares.values() ?? [])]).toEqual([0.25]);
  });
});

describe("the tree processes make", () => {
  const at = (pid: number, parent?: number): SessionProcess => ({
    ...node,
    pid,
    ...(parent === undefined ? {} : { parent }),
  });

  it("puts each under the one that started it, and those the agent started at the top", () => {
    const [shell, other] = processTree([at(102, 101), at(103, 102), at(104, 103), at(105, 101)]);
    expect(shell?.process.pid).toBe(102);
    expect(shell?.children[0]?.process.pid).toBe(103);
    expect(shell?.children[0]?.children[0]?.process.pid).toBe(104);
    expect(shell && under(shell)).toBe(2);
    expect(other?.process.pid).toBe(105);
    expect(other && under(other)).toBe(0);
  });

  it("is a flat list from a machine that tells no parents", () => {
    expect(processTree([at(102), at(103)]).map((one) => one.process.pid)).toEqual([102, 103]);
  });
});
