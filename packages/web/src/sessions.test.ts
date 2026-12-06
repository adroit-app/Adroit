import { describe, expect, it } from "vitest";
import { type Session, startAgents, watchSessions } from "./sessions.ts";

class FakeStream {
  readonly sent: unknown[] = [];
  closed = false;
  readonly #replies: Array<(reply: unknown) => void> = [];
  readonly #queued: unknown[] = [];

  async sendJson(message: unknown): Promise<void> {
    this.sent.push(message);
  }

  recvJson<Message>(): Promise<Message | undefined> {
    if (this.#queued.length > 0)
      return Promise.resolve(this.#queued.shift() as Message | undefined);
    return new Promise((resolve) => this.#replies.push((reply) => resolve(reply as Message)));
  }

  reply(reply: unknown): void {
    const waiting = this.#replies.shift();
    if (waiting) waiting(reply);
    else this.#queued.push(reply);
  }

  close(): void {
    this.closed = true;
  }
}

function session(id: string, started: number): Session {
  return { id, cwd: "/src", agent: "claude", started, running: true, waiting: false };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("watching the sessions", () => {
  it("asks for a watch and tells each list, newest session first", async () => {
    const stream = new FakeStream();
    const seen: string[][] = [];

    watchSessions(stream, (sessions) => seen.push(sessions.map((s) => s.id)));
    stream.reply({ op: "sessions", sessions: [session("a", 1), session("b", 2)] });
    stream.reply({ op: "sessions", sessions: [session("a", 1), session("b", 2), session("c", 3)] });
    await tick();

    expect(stream.sent).toEqual([{ op: "watch" }]);
    expect(seen).toEqual([
      ["b", "a"],
      ["c", "b", "a"],
    ]);
  });

  it("ends with the machine's reason when it refuses", async () => {
    const stream = new FakeStream();
    const watch = watchSessions(stream, () => {});

    stream.reply({ op: "refused", reason: "the sessions could not be read" });

    await expect(watch.ended).resolves.toBe("the sessions could not be read");
    expect(stream.closed).toBe(true);
  });

  it("ends with no reason when the machine ends the stream", async () => {
    const stream = new FakeStream();
    const watch = watchSessions(stream, () => {});

    stream.reply(undefined);

    await expect(watch.ended).resolves.toBeNull();
  });

  it("tells nothing more once closed", async () => {
    const stream = new FakeStream();
    const seen: unknown[] = [];
    const watch = watchSessions(stream, (sessions) => seen.push(sessions));

    watch.close();
    stream.reply({ op: "sessions", sessions: [session("a", 1)] });
    await tick();

    expect(seen).toEqual([]);
    expect(stream.closed).toBe(true);
    await expect(watch.ended).resolves.toBeNull();
  });
});

describe("the agents offered to start", () => {
  it("name the agents acp-adapter serves as their makers do, and any other by its name", () => {
    expect(startAgents(["claude", "codex", "gemini"])).toEqual([
      { id: "claude", label: "Claude Code" },
      { id: "codex", label: "Codex" },
      { id: "gemini", label: "gemini" },
    ]);
  });
});
