import { describe, expect, test, vi } from "vitest";
import { type Carrying, carryBack, type Settled } from "./carry-back.ts";
import type { Copy } from "./editors.ts";
import type { TextReply } from "./machine-text.ts";

const COPY: Copy = {
  terminal: "t1",
  machine: "m1",
  path: "/w/a.rs",
  carried: "v1",
  saved: "v2",
  running: true,
};

const settledNow = () => new Promise((resolve) => setTimeout(resolve));

function machine(settled: Settled, ...replies: (TextReply | Error)[]) {
  const does = {
    read: vi.fn(async () => ({ text: "two", version: "v2", carried: "v1" })),
    write: vi.fn(async () => {
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply ?? { op: "written" as const, version: "v2" };
    }),
    carried: vi.fn(async () => {}),
    discard: vi.fn(async () => {}),
    settle: vi.fn(async () => settled),
    failed: vi.fn(),
  } satisfies Carrying;
  return { does, carrying: carryBack(does) };
}

describe("carrying a copy back", () => {
  test("a save is written over the version the copy was made from, once", async () => {
    const { does, carrying } = machine("later");
    carrying.seen([{ ...COPY, saved: "v1" }]);
    expect(does.read).not.toHaveBeenCalled();

    carrying.seen([COPY]);
    carrying.seen([{ ...COPY, running: false }]);
    await settledNow();

    expect(does.write).toHaveBeenCalledExactlyOnceWith(COPY, "two", {
      is: "version",
      version: "v1",
    });
    expect(does.carried).toHaveBeenCalledWith("t1", "v2");
  });

  test("a change made on the machine is overwritten only when the user says so", async () => {
    const { does, carrying } = machine("overwrite", { op: "changed" });
    carrying.seen([COPY]);
    await settledNow();
    expect(does.write).toHaveBeenLastCalledWith(COPY, "two", { is: "any" });
    expect(does.carried).toHaveBeenCalledWith("t1", "v2");
  });

  test("one left for later is asked of again at the next save", async () => {
    const { does, carrying } = machine("later", { op: "changed" }, { op: "changed" });
    carrying.seen([COPY]);
    await settledNow();
    carrying.seen([{ ...COPY, running: false }]);
    await settledNow();
    expect(does.settle).toHaveBeenCalledTimes(1);
    expect(does.carried).not.toHaveBeenCalled();

    carrying.seen([{ ...COPY, saved: "v3" }]);
    await settledNow();
    expect(does.settle).toHaveBeenCalledTimes(2);
  });

  test("one the user discards is let go and not written", async () => {
    const { does, carrying } = machine("discard", { op: "changed" });
    carrying.seen([{ ...COPY, running: false }]);
    await settledNow();
    expect(does.discard).toHaveBeenCalledWith("t1");
    expect(does.write).toHaveBeenCalledTimes(1);
  });

  test("what a lost machine did not take is told once and carried when it is back", async () => {
    const { does, carrying } = machine("later", new Error("not linked"));
    carrying.seen([COPY]);
    await settledNow();
    carrying.seen([COPY]);
    await settledNow();
    expect(does.failed).toHaveBeenCalledTimes(1);

    carrying.again();
    await settledNow();
    expect(does.carried).toHaveBeenCalledWith("t1", "v2");
  });

  test("a save made while one is carried is carried after it", async () => {
    const { does, carrying } = machine("later");
    carrying.seen([COPY]);
    carrying.seen([{ ...COPY, saved: "v3" }]);
    await settledNow();
    expect(does.write).toHaveBeenCalledTimes(2);
  });

  test("what was written but not told of is told again, not written again", async () => {
    const { does, carrying } = machine("later");
    does.carried.mockRejectedValueOnce(new Error("the link broke"));
    carrying.seen([COPY]);
    await settledNow();
    expect(does.failed).toHaveBeenCalledOnce();

    carrying.again();
    await settledNow();
    expect(does.carried).toHaveBeenCalledTimes(2);
    expect(does.write).toHaveBeenCalledOnce();
  });

  test("told late of what was carried, saves of its own are no conflict", async () => {
    const { does, carrying } = machine("later");
    carrying.seen([COPY]);
    await settledNow();
    does.read.mockResolvedValue({ text: "three", version: "v3", carried: "v2" });
    carrying.seen([{ ...COPY, saved: "v3" }]);
    await settledNow();
    expect(does.write).toHaveBeenLastCalledWith(expect.anything(), "three", {
      is: "version",
      version: "v2",
    });

    does.read.mockResolvedValue({ text: "three", version: "v3", carried: "v3" });
    carrying.seen([{ ...COPY, carried: "v2", saved: "v3" }]);
    await settledNow();
    expect(does.write).toHaveBeenCalledTimes(2);
  });

  test("a version carried before is carried again once another window undid it", async () => {
    const { does, carrying } = machine("later");
    carrying.seen([COPY]);
    await settledNow();
    carrying.seen([COPY]);
    await settledNow();
    expect(does.write).toHaveBeenCalledTimes(2);
  });

  test("a save after one not told of is written over that one", async () => {
    const { does, carrying } = machine("later");
    does.carried.mockRejectedValueOnce(new Error("the link broke"));
    carrying.seen([COPY]);
    await settledNow();
    does.read.mockResolvedValue({ text: "three", version: "v3", carried: "v1" });
    carrying.seen([{ ...COPY, saved: "v3" }]);
    await settledNow();
    expect(does.write).toHaveBeenLastCalledWith(expect.anything(), "three", {
      is: "version",
      version: "v2",
    });
  });

  test("one undone after its machine missed it is undone in the file too", async () => {
    const { does, carrying } = machine("later");
    does.carried.mockRejectedValueOnce(new Error("the link broke"));
    carrying.seen([COPY]);
    await settledNow();
    does.read.mockResolvedValue({ text: "one", version: "v1", carried: "v1" });
    carrying.seen([{ ...COPY, saved: "v1" }]);
    await settledNow();
    expect(does.write).toHaveBeenLastCalledWith(expect.anything(), "one", {
      is: "version",
      version: "v2",
    });
  });
});
