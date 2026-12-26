import { describe, expect, it } from "vitest";
import { type Invoke, linkHome, linkMachine } from "./shell.ts";

/** A shell that answers as the desktop app's does, recording what it was asked. */
function shell(received: Array<Uint8Array | undefined>) {
  const asked: Array<{ command: string; args: unknown; headers?: Record<string, string> }> = [];
  const invoke = (async (
    command: string,
    args?: unknown,
    options?: { headers: Record<string, string> },
  ) => {
    asked.push({ command, args, headers: options?.headers });
    switch (command) {
      case "link_home":
      case "link_machine":
        return 1;
      case "stream_open":
        return 7;
      case "stream_recv": {
        const next = received.shift();
        if (next === undefined) return new Uint8Array([0]).buffer;
        return new Uint8Array([1, ...next]).buffer;
      }
      default:
        return null;
    }
  }) as Invoke;
  return { asked, invoke };
}

describe("a link through the desktop shell", () => {
  it("asks a stream's question and reads its one answer by the stream's number", async () => {
    const { asked, invoke } = shell([new TextEncoder().encode('{"op":"sessions"}')]);
    const link = await linkHome(invoke);

    const reply = await link.ask<{ op: string }>("sessions", { op: "list" });

    expect(reply).toEqual({ op: "sessions" });
    expect(asked[1]).toEqual({ command: "stream_open", args: { link: 1, name: "sessions" } });
    const sent = asked.find((one) => one.command === "stream_send");
    expect(new TextDecoder().decode(sent?.args as Uint8Array)).toBe('{"op":"list"}');
    expect(sent?.headers).toEqual({ stream: "7" });
    expect(asked.some((one) => one.command === "stream_finish")).toBe(true);
  });

  it("links to another machine by its address and key, the streams opened on that link", async () => {
    const { asked, invoke } = shell([]);
    (await linkMachine(invoke, "studio:7413", "b".repeat(64))).open("work");

    expect(asked.slice(0, 2)).toEqual([
      { command: "link_machine", args: { address: "studio:7413", server: "b".repeat(64) } },
      { command: "stream_open", args: { link: 1, name: "work" } },
    ]);
  });

  it("opens an environment's streams in it, and the machine's own without it", async () => {
    const { asked, invoke } = shell([]);
    const work = (await linkHome(invoke)).within("work");
    for (const name of ["sessions", "session/s1", "server", "metrics", "pairing", "environments"])
      work.open(name);

    expect(
      asked
        .filter((one) => one.command === "stream_open")
        .map((one) => (one.args as { name: string }).name),
    ).toEqual([
      "@work/sessions",
      "@work/session/s1",
      "server",
      "metrics",
      "pairing",
      "environments",
    ]);
  });

  it("stays linked when what is within an environment is let go", async () => {
    const { asked, invoke } = shell([]);
    (await linkHome(invoke)).within("work").close();

    expect(asked.map((one) => one.command)).toEqual(["link_home"]);
  });

  it("tells an empty message from the end of the stream", async () => {
    const { invoke } = shell([new Uint8Array([])]);
    const stream = (await linkHome(invoke)).open("work");

    expect(await stream.recv()).toEqual(new Uint8Array([]));
    expect(await stream.recv()).toBeUndefined();
  });

  it("lets a closed stream and link go in the shell", async () => {
    const { asked, invoke } = shell([]);
    const link = await linkHome(invoke);
    link.open("work").close();
    link.close();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const commands = asked.map((one) => one.command);
    expect(commands).toContain("stream_reset");
    expect(commands).toContain("stream_free");
    expect(commands).toContain("link_free");
  });
});
