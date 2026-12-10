import { describe, expect, it } from "vitest";
import { memory, type ProcessReading, pollProcesses, type SessionProcess } from "./processes.ts";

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
    expect(seen.at(-1)).toEqual({ processes: [node], error: null });
    listed = [];
    timer.tick();
    await settle();
    expect(seen.at(-1)).toEqual({ processes: [], error: null });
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
    expect(seen.at(-1)).toEqual({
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
    expect(seen.at(-1)).toEqual({ processes: [], error: null });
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

describe("memory", () => {
  it("reads in the unit that keeps it short", () => {
    expect(memory(512)).toBe("512 B");
    expect(memory(52_428_800)).toBe("50.0 MB");
    expect(memory(3 * 1024 ** 3)).toBe("3.0 GB");
  });
});
