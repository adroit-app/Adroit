import { describe, expect, it } from "vitest";
import { type CarryChannel, type CarryEnd, carryFiles } from "./file-carry.ts";
import type { FileReply } from "./folders.ts";

type Request = { op: string; paths?: string[]; names?: string[]; folder?: string };

/** A machine answering each request with what `answers` queues for it. */
function machine(name: string, answers: Record<string, (FileReply | Uint8Array | Error)[]>) {
  const asked: Request[] = [];
  const took: Uint8Array[] = [];
  const events: string[] = [];
  let open = 0;
  const end: CarryEnd = {
    name,
    open: (stream): CarryChannel => {
      expect(stream).toBe("file");
      open += 1;
      let left: (FileReply | Uint8Array | Error)[] = [];
      let closed = false;
      const next = () => {
        const one = left.shift();
        if (one instanceof Error) throw one;
        return one;
      };
      return {
        async sendJson(message) {
          const request = message as Request;
          asked.push(request);
          left = [...(answers[request.op] ?? [new Error("the request does not read")])];
        },
        async send(message) {
          took.push(message);
        },
        async recv() {
          return next() as Uint8Array | undefined;
        },
        async recvJson<Message>() {
          return next() as Message | undefined;
        },
        finish: () => void events.push("finish"),
        close() {
          if (!closed) open -= 1;
          closed = true;
        },
      };
    },
  };
  return { end, asked, took, events, open: () => open };
}

const piece = (...bytes: number[]) => new Uint8Array(bytes);
const clip = (moving: boolean, ...paths: string[]) => ({ machine: "a", paths, moving });

describe("carryFiles", () => {
  it("passes on what one machine sends to the other, and tells how much went", async () => {
    const from = machine("laptop", { send: [piece(0, 1), piece(1, 2, 3)] });
    const to = machine("studio", {
      receive: [
        { op: "receiving", taken: [], stage: ".s" },
        { op: "transferred", paths: ["/d/a", "/d/b"], skipped: [] },
      ],
    });
    const progress: number[] = [];

    const reply = await carryFiles(from.end, to.end, clip(false, "/w/a", "/w/b"), "/d", (bytes) =>
      progress.push(bytes),
    );

    expect(to.asked).toEqual([{ op: "receive", folder: "/d", names: ["a", "b"] }]);
    expect(from.asked).toEqual([{ op: "send", paths: ["/w/a", "/w/b"], stage: ".s" }]);
    expect(to.took).toEqual([piece(0, 1), piece(1, 2, 3)]);
    expect(progress).toEqual([2, 5]);
    expect(reply).toMatchObject({ op: "transferred", paths: ["/d/a", "/d/b"], skipped: [] });
    expect([from.open(), to.open()]).toEqual([0, 0]);
  });

  it("does not send what is taken there, nor two of one name", async () => {
    const from = machine("laptop", { send: [piece(0)] });
    const to = machine("studio", {
      receive: [
        { op: "receiving", taken: ["a"], stage: ".s" },
        { op: "transferred", paths: ["/d/b"], skipped: [] },
      ],
    });

    const reply = await carryFiles(
      from.end,
      to.end,
      clip(false, "/w/a", "/w/b", "/other/b"),
      "/d",
      () => {},
    );

    expect(from.asked).toEqual([{ op: "send", paths: ["/w/b"], stage: ".s" }]);
    expect(reply).toMatchObject({ paths: ["/d/b"], skipped: ["/other/b", "/w/a"] });
  });

  it("trashes only what the other machine holds, once it said so", async () => {
    const from = machine("laptop", {
      send: [piece(0)],
      trash: [{ op: "trashed", paths: [], failed: [{ path: "/w/a", reason: "no trash here" }] }],
    });
    const to = machine("studio", {
      receive: [
        { op: "receiving", taken: [], stage: ".s" },
        {
          op: "transferred",
          paths: ["/d/a"],
          skipped: ["b"],
          failed: [{ path: "c", reason: "full" }],
        },
      ],
    });

    const reply = await carryFiles(
      from.end,
      to.end,
      clip(true, "/w/a", "/w/b", "/w/c"),
      "/d",
      () => {},
    );

    expect(from.asked.at(-1)).toEqual({ op: "trash", paths: ["/w/a"] });
    expect(reply).toEqual({
      op: "transferred",
      paths: ["/d/a"],
      skipped: ["/w/b"],
      failed: [{ path: "/w/c", reason: "full" }],
      kept: [{ path: "/w/a", reason: "no trash here" }],
    });
  });

  it("tells what did not arrive when the machine sending is lost, and leaves it there", async () => {
    const from = machine("laptop", {
      send: [piece(0), new Error("the link closed")],
      trash: [{ op: "trashed", paths: ["/w/a"] }],
    });
    const to = machine("studio", {
      receive: [
        { op: "receiving", taken: [], stage: ".s" },
        { op: "transferred", paths: ["/d/a"], skipped: [] },
      ],
    });

    const reply = await carryFiles(from.end, to.end, clip(true, "/w/a", "/w/b"), "/d", () => {});

    expect(from.asked.at(-1)).toEqual({ op: "trash", paths: ["/w/a"] });
    expect(reply).toMatchObject({
      paths: ["/d/a"],
      failed: [{ path: "/w/b", reason: "the link closed" }],
    });
  });

  it("takes nothing away when the other machine does not say what it holds", async () => {
    const from = machine("laptop", { send: [piece(0)] });
    const lost = machine("studio", {
      receive: [{ op: "receiving", taken: [], stage: ".s" }, new Error("the link closed")],
    });
    await expect(
      carryFiles(from.end, lost.end, clip(true, "/w/a"), "/d", () => {}),
    ).rejects.toThrow("the link closed");
    expect(from.asked.map((one) => one.op)).toEqual(["send"]);
    expect([from.open(), lost.open()]).toEqual([0, 0]);
  });

  it("names the machine that cannot take files, as an older one", async () => {
    const from = machine("laptop", {});
    const old = machine("studio", {});
    await expect(
      carryFiles(from.end, old.end, clip(false, "/w/a"), "/d", () => {}),
    ).rejects.toThrow("studio: the request does not read");
    expect(from.asked).toEqual([]);
  });
});
