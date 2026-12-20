import type { PromptFate, SessionChat } from "@next-adroit/chat";
import { describe, expect, it } from "vitest";
import { PromptDrafts } from "./prompt-drafts.ts";
import { showsAgain, UnsettledPrompts } from "./unsettled.ts";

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

type Request = Parameters<SessionChat["prompt"]>[0];

const lost = { code: -32603, message: "the session ended", data: { unanswered: true } };
const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
const text = (words: string) => ({ prompt: [{ type: "text" as const, text: words }] });
const fails = async () => {
  throw lost;
};
const told = (fate: PromptFate) => ({ fate: async () => fate });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A conversation that shows a prompt as a Chat does: handed to the connection
 * under a new key, by a `send` of the same `unsettled`.
 */
function conversation(
  unsettled: UnsettledPrompts,
  fate: PromptFate,
  answer: () => Promise<never> = () => new Promise<never>(() => {}),
) {
  const sent: Request[] = [];
  const shown: Request["prompt"][] = [];
  const send = unsettled.keep("m", "s", (request) => {
    sent.push(request);
    return answer();
  });
  return {
    sent,
    shown,
    chat: {
      ...told(fate),
      show: async (prompt: Request["prompt"]) => {
        shown.push(prompt);
        void send({ prompt, idempotencyKey: `new-${shown.length}` }).catch(() => {});
      },
    },
  };
}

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
    await new UnsettledPrompts(disk).restore("m", "s", told("lost"), composer, new PromptDrafts());
    expect(composer.draft).toBe("");
  });

  it("gives back to the composer a prompt lost on the way that the host never took", async () => {
    const disk = storage();
    const sent = new UnsettledPrompts(disk).keep("m", "s", fails);
    await expect(sent({ ...text("lost words"), idempotencyKey: "k1" })).rejects.toBe(lost);

    const composer = new Composer();
    composer.draft = "half written";
    const drafts = new PromptDrafts();
    const again = new UnsettledPrompts(disk);
    await again.restore("m", "s", told("lost"), composer, drafts);

    expect(composer.draft).toBe("lost words\n\nhalf written");
    expect(drafts.get("m", "s")).toBe("lost words\n\nhalf written");
    const later = new Composer();
    await again.restore("m", "s", told("lost"), later, drafts);
    expect(later.draft).toBe("");
  });

  it("drops a lost prompt the conversation shows", async () => {
    const unsettled = new UnsettledPrompts(storage());
    await unsettled
      .keep("m", "s", async () => {
        throw new Error("the link failed");
      })({ ...text("reached"), idempotencyKey: "k1" })
      .catch(() => {});

    const composer = new Composer();
    await unsettled.restore("m", "s", told("told"), composer, new PromptDrafts());
    expect(composer.draft).toBe("");
    await unsettled.restore("m", "s", told("lost"), composer, new PromptDrafts());
    expect(composer.draft).toBe("");
  });

  it("shows a prompt the agent has yet to take in, sent again under the key it was first sent with", async () => {
    const disk = storage();
    await new UnsettledPrompts(disk)
      .keep(
        "m",
        "s",
        fails,
      )({ ...text("on its way"), idempotencyKey: "k1" })
      .catch(() => {});

    const unsettled = new UnsettledPrompts(disk);
    const { chat, sent, shown } = conversation(unsettled, "waiting");
    const composer = new Composer();
    await unsettled.restore("m", "s", chat, composer, new PromptDrafts());

    expect(composer.draft).toBe("");
    expect(shown).toEqual([text("on its way").prompt]);
    expect(sent).toEqual([{ ...text("on its way"), idempotencyKey: "new-1", sentAs: "k1" }]);
  });

  it("keeps the first key of a prompt shown again however often its conversation closes", async () => {
    const unsettled = new UnsettledPrompts(storage());
    await unsettled
      .keep(
        "m",
        "s",
        fails,
      )({ ...text("on its way"), idempotencyKey: "k1" })
      .catch(() => {});

    const first = conversation(unsettled, "waiting", fails);
    await unsettled.restore("m", "s", first.chat, new Composer(), new PromptDrafts());
    await settle();
    const second = conversation(unsettled, "waiting", async () => ({ messageId: "m1" }) as never);
    await unsettled.restore("m", "s", second.chat, new Composer(), new PromptDrafts());
    await settle();

    expect(second.sent).toMatchObject([{ sentAs: "k1" }]);
    const third = conversation(unsettled, "waiting");
    await unsettled.restore("m", "s", third.chat, new Composer(), new PromptDrafts());
    expect(third.shown).toEqual([]);
  });

  it("asks for a prompt's fate from where the log was when it was first sent", async () => {
    const unsettled = new UnsettledPrompts(storage());
    await unsettled
      .keep(
        "m",
        "s",
        fails,
        () => 7,
      )({ ...text("words"), idempotencyKey: "k1" })
      .catch(() => {});

    const asked: unknown[] = [];
    await unsettled.restore(
      "m",
      "s",
      {
        fate: async (...question) => {
          asked.push(question);
          return "told";
        },
      },
      new Composer(),
      new PromptDrafts(),
    );

    expect(asked).toEqual([["k1", 7]]);
  });

  it("keeps a prompt whose fate the new connection could not tell", async () => {
    const unsettled = new UnsettledPrompts(storage());
    await unsettled
      .keep(
        "m",
        "s",
        fails,
      )({ ...text("unknown"), idempotencyKey: "k1" })
      .catch(() => {});

    const composer = new Composer();
    await unsettled.restore(
      "m",
      "s",
      {
        fate: async () => {
          throw new Error("ended again");
        },
      },
      composer,
      new PromptDrafts(),
    );
    expect(composer.draft).toBe("");
    await unsettled.restore("m", "s", told("lost"), composer, new PromptDrafts());
    expect(composer.draft).toBe("unknown");
  });

  it("leaves a prompt still on its way, and settles it once the view that sent it gives it up", async () => {
    const unsettled = new UnsettledPrompts(storage());
    let giveUp: (error: unknown) => void = () => {};
    const sending = unsettled.keep(
      "m",
      "s",
      () => new Promise((_, reject) => (giveUp = reject)),
    )({ ...text("uploading"), idempotencyKey: "k1" });
    sending.catch(() => {});

    const composer = new Composer();
    await unsettled.restore("m", "s", told("lost"), composer, new PromptDrafts());
    expect(composer.draft).toBe("");

    giveUp(lost);
    await settle();
    expect(composer.draft).toBe("uploading");
  });

  it("keeps a prompt for this page that the browser has no room to store", async () => {
    const full = {
      ...storage(),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const unsettled = new UnsettledPrompts(full);
    await unsettled
      .keep(
        "m",
        "s",
        fails,
      )({ ...text("large"), idempotencyKey: "k1" })
      .catch(() => {});

    const composer = new Composer();
    await unsettled.restore("m", "s", told("lost"), composer, new PromptDrafts());
    expect(composer.draft).toBe("large");
  });

  it("gives a lost prompt back once when two views of the conversation link again", async () => {
    const unsettled = new UnsettledPrompts(storage());
    await unsettled
      .keep(
        "m",
        "s",
        fails,
      )({ ...text("lost words"), idempotencyKey: "k1" })
      .catch(() => {});

    const drafts = new PromptDrafts();
    const left = new Composer();
    const right = new Composer();
    drafts.open("m", "s", left);
    drafts.open("m", "s", right);
    await Promise.all([
      unsettled.restore("m", "s", told("lost"), left, drafts),
      unsettled.restore("m", "s", told("lost"), right, drafts),
    ]);

    expect(left.draft).toBe("lost words");
    expect(right.draft).toBe("lost words");
  });

  it("shows and sends again whole, under its key, a lost prompt the composer cannot hold", async () => {
    const disk = storage();
    const prompt = [{ type: "text" as const, text: "see" }, image];
    await new UnsettledPrompts(disk)
      .keep(
        "m",
        "s",
        fails,
      )({ prompt, idempotencyKey: "k1" })
      .catch(() => {});

    const unsettled = new UnsettledPrompts(disk);
    const { chat, sent, shown } = conversation(unsettled, "lost");
    const composer = new Composer();
    await unsettled.restore("m", "s", chat, composer, new PromptDrafts());

    expect(composer.draft).toBe("");
    expect(shown).toEqual([prompt]);
    expect(sent).toEqual([{ prompt, idempotencyKey: "new-1", sentAs: "k1" }]);
  });

  it("sends a prompt again the way it was first to be delivered", async () => {
    const disk = storage();
    await new UnsettledPrompts(disk)
      .keep(
        "m",
        "s",
        fails,
      )({ prompt: [image], idempotencyKey: "k1", delivery: "next" })
      .catch(() => {});

    const unsettled = new UnsettledPrompts(disk);
    const { chat, sent } = conversation(unsettled, "lost");
    await unsettled.restore("m", "s", chat, new Composer(), new PromptDrafts());

    expect(sent).toEqual([
      { prompt: [image], idempotencyKey: "new-1", sentAs: "k1", delivery: "next" },
    ]);
  });

  it("keeps a prompt to show for a later connection when this one takes none", async () => {
    const unsettled = new UnsettledPrompts(storage());
    await unsettled
      .keep(
        "m",
        "s",
        fails,
      )({ ...text("on its way"), idempotencyKey: "k1" })
      .catch(() => {});

    const composer = new Composer();
    await unsettled.restore("m", "s", told("waiting"), composer, new PromptDrafts());
    expect(composer.draft).toBe("");

    const { chat, shown } = conversation(unsettled, "waiting");
    await unsettled.restore("m", "s", chat, composer, new PromptDrafts());
    expect(shown).toEqual([text("on its way").prompt]);
  });

  it("shows a prompt again once when two views of the conversation link again", async () => {
    const unsettled = new UnsettledPrompts(storage());
    await unsettled
      .keep(
        "m",
        "s",
        fails,
      )({ prompt: [image], idempotencyKey: "k1" })
      .catch(() => {});

    const { chat, sent } = conversation(unsettled, "lost");
    const drafts = new PromptDrafts();
    await Promise.all([
      unsettled.restore("m", "s", chat, new Composer(), drafts),
      unsettled.restore("m", "s", chat, new Composer(), drafts),
    ]);

    expect(sent).toHaveLength(1);
  });

  it("keeps each conversation's prompts apart", async () => {
    const disk = storage();
    await new UnsettledPrompts(disk)
      .keep(
        "m",
        "other",
        fails,
      )({ ...text("elsewhere"), idempotencyKey: "k1" })
      .catch(() => {});

    const composer = new Composer();
    await new UnsettledPrompts(disk).restore("m", "s", told("lost"), composer, new PromptDrafts());
    expect(composer.draft).toBe("");
  });

  it("reads an earlier unanswered prompt that says the same along with a later one", async () => {
    const unsettled = new UnsettledPrompts(storage());
    const positions = [5, 9, 12];
    const send = unsettled.keep("m", "s", fails, () => positions.shift() ?? 0);
    await send({ ...text("go on"), idempotencyKey: "k1" }).catch(() => {});
    await send({ ...text("go on"), idempotencyKey: "k2" }).catch(() => {});
    await send({ ...text("other"), idempotencyKey: "k3" }).catch(() => {});

    const asked: unknown[] = [];
    const fate = async (...question: unknown[]): Promise<PromptFate> => {
      asked.push(question);
      return "told";
    };
    await unsettled.restore("m", "s", { fate }, new Composer(), new PromptDrafts());

    expect(asked).toEqual([
      ["k1", 5],
      ["k2", 5],
      ["k3", 12],
    ]);
  });
});

describe("showsAgain", () => {
  function opened(replayed: () => Promise<void>) {
    const sent: Request["prompt"][] = [];
    const connection = {
      readOnly: false,
      replayed,
      fate: async (): Promise<PromptFate> => "waiting",
    };
    const chat = {
      connection: {} as unknown,
      updateComplete: Promise.resolve(true),
      controller: { send: (prompt: Request["prompt"]) => void sent.push(prompt) },
    };
    return { sent, connection, chat };
  }

  it("sends through the conversation the chat shows", async () => {
    const { sent, connection, chat } = opened(async () => {});
    const again = showsAgain(chat, connection);

    await expect(again.fate("k1")).resolves.toBe("waiting");
    await again.show?.(text("held").prompt);

    expect(sent).toEqual([text("held").prompt]);
  });

  it("tells and sends nothing once the chat shows another conversation", async () => {
    let replayed = () => {};
    const { sent, connection, chat } = opened(() => new Promise((resolve) => (replayed = resolve)));
    const again = showsAgain(chat, connection);

    const fate = again.fate("k1");
    await settle();
    chat.connection = {};
    replayed();

    await expect(fate).rejects.toThrow();
    await expect(again.show?.(text("held").prompt)).rejects.toThrow();
    expect(sent).toEqual([]);
  });
});
