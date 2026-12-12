import { describe, expect, it } from "vitest";
import { PromptDrafts } from "./prompt-drafts.ts";
import { UnsettledPrompts } from "./unsettled.ts";

function storage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

class Composer extends EventTarget {
  draft = "";
}

const lost = { code: -32603, message: "the session ended", data: { unanswered: true } };
const text = (words: string) => ({ prompt: [{ type: "text" as const, text: words }] });

describe("UnsettledPrompts", () => {
  it("forgets a prompt once the agent took or refused it", async () => {
    const disk = storage();
    const unsettled = new UnsettledPrompts(disk);
    const took = unsettled.keep("m", "s", async () => ({ stopReason: "end_turn" }) as never);
    const refused = unsettled.keep("m", "s", async () => {
      throw { code: -32602, message: "no" };
    });

    await took({ ...text("one"), idempotencyKey: "k1" });
    await expect(refused({ ...text("two"), idempotencyKey: "k2" })).rejects.toMatchObject({
      code: -32602,
    });

    const composer = new Composer();
    await new UnsettledPrompts(disk).restore(
      "m",
      "s",
      { took: async () => false },
      composer,
      new PromptDrafts(),
    );
    expect(composer.draft).toBe("");
  });

  it("gives back to the composer a prompt lost on the way that the host never took", async () => {
    const disk = storage();
    const sent = new UnsettledPrompts(disk).keep("m", "s", async () => {
      throw lost;
    });
    await expect(sent({ ...text("lost words"), idempotencyKey: "k1" })).rejects.toBe(lost);

    const composer = new Composer();
    composer.draft = "half written";
    const drafts = new PromptDrafts();
    const again = new UnsettledPrompts(disk);
    await again.restore("m", "s", { took: async () => false }, composer, drafts);

    expect(composer.draft).toBe("lost words\n\nhalf written");
    expect(drafts.get("m", "s")).toBe("lost words\n\nhalf written");
    const later = new Composer();
    await again.restore("m", "s", { took: async () => false }, later, drafts);
    expect(later.draft).toBe("");
  });

  it("drops a lost prompt the host did take, which the conversation shows", async () => {
    const disk = storage();
    const unsettled = new UnsettledPrompts(disk);
    await unsettled
      .keep("m", "s", async () => {
        throw new Error("the link failed");
      })({ ...text("reached"), idempotencyKey: "k1" })
      .catch(() => {});

    const composer = new Composer();
    await unsettled.restore(
      "m",
      "s",
      { took: async (key) => key === "k1" },
      composer,
      new PromptDrafts(),
    );
    expect(composer.draft).toBe("");
    await unsettled.restore("m", "s", { took: async () => false }, composer, new PromptDrafts());
    expect(composer.draft).toBe("");
  });

  it("keeps a prompt whose fate the new connection could not tell, and one still on its way", async () => {
    const disk = storage();
    const unsettled = new UnsettledPrompts(disk);
    await unsettled
      .keep("m", "s", async () => {
        throw lost;
      })({ ...text("unknown"), idempotencyKey: "k1" })
      .catch(() => {});
    let answer: (value: never) => void = () => {};
    void unsettled.keep(
      "m",
      "s",
      () => new Promise((resolve) => (answer = resolve)),
    )({
      ...text("on its way"),
      idempotencyKey: "k2",
    });

    const composer = new Composer();
    await unsettled.restore(
      "m",
      "s",
      {
        took: async () => {
          throw new Error("ended again");
        },
      },
      composer,
      new PromptDrafts(),
    );
    expect(composer.draft).toBe("");
    await unsettled.restore("m", "s", { took: async () => false }, composer, new PromptDrafts());
    expect(composer.draft).toBe("unknown");
    answer(undefined as never);
  });

  it("gives a lost prompt back once when two views of the conversation link again", async () => {
    const disk = storage();
    const unsettled = new UnsettledPrompts(disk);
    await unsettled
      .keep("m", "s", async () => {
        throw lost;
      })({ ...text("lost words"), idempotencyKey: "k1" })
      .catch(() => {});

    const drafts = new PromptDrafts();
    const left = new Composer();
    const right = new Composer();
    drafts.open("m", "s", left);
    drafts.open("m", "s", right);
    await Promise.all([
      unsettled.restore("m", "s", { took: async () => false }, left, drafts),
      unsettled.restore("m", "s", { took: async () => false }, right, drafts),
    ]);

    expect(left.draft).toBe("lost words");
    expect(right.draft).toBe("lost words");
  });

  it("sends again whole, under its key and as it was to be delivered, a lost prompt the composer cannot hold", async () => {
    const disk = storage();
    const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
    await new UnsettledPrompts(disk)
      .keep("m", "s", async () => {
        throw lost;
      })({ prompt: [{ type: "text", text: "see" }, image], idempotencyKey: "k1", delivery: "next" })
      .catch(() => {});

    const sent: unknown[] = [];
    const composer = new Composer();
    await new UnsettledPrompts(disk).restore(
      "m",
      "s",
      {
        took: async () => false,
        prompt: async (request) => {
          sent.push(request);
          return { stopReason: "end_turn" } as never;
        },
      },
      composer,
      new PromptDrafts(),
    );

    expect(composer.draft).toBe("");
    expect(sent).toEqual([
      { prompt: [{ type: "text", text: "see" }, image], idempotencyKey: "k1", delivery: "next" },
    ]);
  });

  it("gives back the words of a whole prompt the agent refused when sent again", async () => {
    const disk = storage();
    const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
    await new UnsettledPrompts(disk)
      .keep("m", "s", async () => {
        throw lost;
      })({ prompt: [{ type: "text", text: "see" }, image], idempotencyKey: "k1" })
      .catch(() => {});

    const composer = new Composer();
    const drafts = new PromptDrafts();
    await new UnsettledPrompts(disk).restore(
      "m",
      "s",
      {
        took: async () => false,
        prompt: async () => {
          throw { code: -32000, message: "rate limited" };
        },
      },
      composer,
      drafts,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(composer.draft).toBe("see");
    expect(drafts.get("m", "s")).toBe("see");
  });

  it("sends a whole lost prompt again once when two views of the conversation link again", async () => {
    const disk = storage();
    const unsettled = new UnsettledPrompts(disk);
    const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
    await unsettled
      .keep("m", "s", async () => {
        throw lost;
      })({ prompt: [{ type: "text", text: "see" }, image], idempotencyKey: "k1" })
      .catch(() => {});

    let sent = 0;
    const chat = {
      took: async () => false,
      prompt: async () => {
        sent += 1;
        return new Promise<never>(() => {});
      },
    };
    const drafts = new PromptDrafts();
    await Promise.all([
      unsettled.restore("m", "s", chat, new Composer(), drafts),
      unsettled.restore("m", "s", chat, new Composer(), drafts),
    ]);

    expect(sent).toBe(1);
  });

  it("keeps each conversation's prompts apart", async () => {
    const disk = storage();
    await new UnsettledPrompts(disk)
      .keep("m", "other", async () => {
        throw lost;
      })({ ...text("elsewhere"), idempotencyKey: "k1" })
      .catch(() => {});

    const composer = new Composer();
    await new UnsettledPrompts(disk).restore(
      "m",
      "s",
      { took: async () => false },
      composer,
      new PromptDrafts(),
    );
    expect(composer.draft).toBe("");
  });
});
