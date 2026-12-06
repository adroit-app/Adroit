import { describe, expect, it } from "vitest";

import { askGithub, checksStanding, checksSummary, type Item, withImages } from "./github.ts";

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

describe("asking GitHub", () => {
  it("answers each request with the reply that came in its turn", async () => {
    const stream = new FakeStream();
    const github = askGithub(stream);

    const pulls = github.ask({ op: "list", path: "/a", listing: "pulls" });
    const issues = github.ask({ op: "list", path: "/a", listing: "issues" });
    stream.reply({ op: "listed", slug: "o/a", items: [] });
    stream.reply({ op: "failed", reason: "no login" });

    await expect(pulls).resolves.toEqual({ op: "listed", slug: "o/a", items: [] });
    await expect(issues).resolves.toEqual({ op: "failed", reason: "no login" });
    expect(stream.sent).toEqual([
      { op: "list", path: "/a", listing: "pulls" },
      { op: "list", path: "/a", listing: "issues" },
    ]);
  });

  it("answers what is still asked as failed once the stream ends", async () => {
    const stream = new FakeStream();
    const github = askGithub(stream);

    const asked = github.ask({ op: "list", path: "/a", listing: "pulls" });
    stream.reply(undefined);

    await expect(asked).resolves.toEqual({ op: "failed", reason: "the machine stopped answering" });
    await expect(github.ask({ op: "list", path: "/a", listing: "pulls" })).resolves.toEqual({
      op: "failed",
      reason: "the machine stopped answering",
    });
  });
});

describe("a pull request's checks", () => {
  const pull = (passed: number, failed: number, pending: number): Item => ({
    number: 1,
    title: "",
    url: "",
    author: "",
    draft: false,
    created_at: "",
    updated_at: "",
    labels: [],
    assignees: [],
    pull: {
      head: "h",
      base: "main",
      additions: 0,
      deletions: 0,
      changed_files: 0,
      requested: [],
      checks: { passed, failed, pending, failing: [] },
    },
  });

  it("say how they stand at a glance", () => {
    expect(checksSummary(pull(3, 0, 0))).toBe("✓ 3");
    expect(checksSummary(pull(2, 1, 1))).toBe("✗ 1 · … 1 · ✓ 2");
    expect(checksSummary(pull(0, 0, 0))).toBe("");
    expect(checksSummary({ ...pull(0, 0, 0), pull: undefined })).toBe("");
  });

  it("stand as their worst: a failure, else one still running, else all passed", () => {
    expect(checksStanding(pull(2, 1, 1))).toBe("fail");
    expect(checksStanding(pull(2, 0, 1))).toBe("run");
    expect(checksStanding(pull(2, 0, 0))).toBe("done");
    expect(checksStanding(pull(0, 0, 0))).toBeUndefined();
    expect(checksStanding({ ...pull(0, 0, 0), pull: undefined })).toBeUndefined();
  });
});

describe("a post's images", () => {
  it("are shown from the bytes the machine fetched, in place of their addresses", () => {
    const images = [{ address: "https://x/a.png", mime_type: "image/png", data: "AAAA" }];

    expect(withImages("see ![shot](https://x/a.png) and https://x/a.png", images)).toBe(
      "see ![shot](data:image/png;base64,AAAA) and data:image/png;base64,AAAA",
    );
    expect(withImages("![other](https://y/b.png)", images)).toBe("![other](https://y/b.png)");
  });
});

describe("an image's address", () => {
  it("is replaced only where it ends, not inside a longer address", () => {
    const images = [
      { address: "https://x/a.png", mime_type: "image/png", data: "SMALL" },
      { address: "https://x/a.png?size=large", mime_type: "image/png", data: "LARGE" },
    ];

    expect(withImages("![s](https://x/a.png) ![l](https://x/a.png?size=large)", images)).toBe(
      "![s](data:image/png;base64,SMALL) ![l](data:image/png;base64,LARGE)",
    );
  });
});
