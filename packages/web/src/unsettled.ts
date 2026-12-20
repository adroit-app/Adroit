// A prompt whose conversation closed, or whose link failed, before it was
// answered may or may not have reached the session. Its key and what it says
// are kept for this window until that is known from the host's log. One the
// host never took goes back to the composer rather than being lost; one the
// conversation has yet to show is shown as sent. The composer holds text
// alone, so a lost one that carries more is shown and sent again whole.
// Whatever is sent again goes under the key it was first sent with, so the
// agent runs it once.

import { type SessionChat, unanswered } from "@next-adroit/chat";
import type { DraftComposer, DraftStorage, PromptDrafts } from "./prompt-drafts.ts";

type Request = Parameters<SessionChat["prompt"]>[0];
type Prompt = Request["prompt"];

interface Kept {
  key: string;
  text: string;
  /** The whole prompt, when it is more than that text. */
  prompt?: Prompt;
  delivery?: Request["delivery"];
  /** Where the host's log was when the prompt was first sent. */
  after?: number;
}

/** What a conversation opened again tells and does of the prompts sent before it. */
export interface LostPromptChat extends Pick<SessionChat, "fate"> {
  /** Shows `prompt` as one sent here, through the `send` kept; absent where none is taken. */
  show?(prompt: Prompt): Promise<void>;
}

/** What showing a prompt again needs of an `<adroit-chat>`. */
interface ShowingChat {
  readonly connection: unknown;
  readonly updateComplete: Promise<unknown>;
  readonly controller: { send(prompt: Prompt): unknown } | null | undefined;
}

/**
 * `connection`, with a prompt sent before it shown again in `chat` as one sent
 * here. `chat` must show `connection` by now; once it shows another, nothing
 * is told or sent, as that would reach the other conversation.
 */
export function showsAgain(
  chat: ShowingChat,
  connection: Pick<SessionChat, "fate" | "readOnly" | "replayed">,
): LostPromptChat {
  const shown = chat.connection;
  const check = () => {
    if (chat.connection !== shown) throw new Error("the chat shows another conversation");
  };
  return {
    async fate(key, after) {
      // Waited for before asking, so a prompt is sent on what is true by then.
      await chat.updateComplete;
      await connection.replayed();
      const fate = await connection.fate(key, after);
      check();
      return fate;
    },
    ...(connection.readOnly
      ? {}
      : {
          async show(prompt: Prompt) {
            check();
            chat.controller?.send(prompt);
          },
        }),
  };
}

export class UnsettledPrompts {
  /** Prompts sent from this page and not yet answered, by key, which no restore may take. */
  readonly #flying = new Map<string, Promise<unknown>>();
  /** Keys of the prompts about to be shown again. */
  readonly #showing = new Set<string>();
  /** The first key of each prompt shown again, which a Chat sends under a new one. */
  readonly #firstKeys = new WeakMap<Prompt, string>();
  /** The browser may have no room for a prompt with images. */
  readonly #memory = new Map<string, Kept[]>();
  constructor(readonly storage?: DraftStorage) {}

  /**
   * `send`, keeping each prompt until it is answered, or refused by the agent.
   * `position` tells where the host's log is to be read from for a prompt sent now.
   */
  keep(
    machine: string,
    session: string,
    send: SessionChat["prompt"],
    position: SessionChat["position"] = () => 0,
  ): SessionChat["prompt"] {
    return (request) => {
      const first = this.#firstKeys.get(request.prompt);
      const key = first ?? request.idempotencyKey;
      const kept = this.#get(machine, session);
      const others = kept.filter((one) => one.key !== key);
      const before = kept.find((one) => one.key === key);
      // A Chat sends what it is given again without saying when to deliver it.
      const delivery = request.delivery ?? before?.delivery;
      const text = textOf(request.prompt);
      // A message in the log names no prompt: which of those that say the same
      // it stands for shows only when the log is read from the first of them.
      const same = others.filter((one) => one.text === text).map((one) => one.after ?? 0);
      this.#put(machine, session, [
        ...others,
        {
          key,
          text,
          ...(request.prompt.length === 1 && holdsText(request.prompt)
            ? {}
            : { prompt: request.prompt }),
          ...(delivery === undefined ? {} : { delivery }),
          after: before ? (before.after ?? 0) : Math.min(position(request.prompt), ...same),
        },
      ]);
      const flight = this.#fly(
        machine,
        session,
        key,
        send(
          first === undefined
            ? request
            : { ...request, sentAs: first, ...(delivery === undefined ? {} : { delivery }) },
        ),
      );
      this.#flying.set(key, flight);
      return flight;
    };
  }

  async #fly<Answer>(
    machine: string,
    session: string,
    key: string,
    sent: Promise<Answer>,
  ): Promise<Answer> {
    try {
      const answer = await sent;
      this.#settle(machine, session, key);
      return answer;
    } catch (error) {
      if (!unanswered(error)) this.#settle(machine, session, key);
      throw error;
    } finally {
      this.#flying.delete(key);
    }
  }

  /**
   * Settles each prompt not answered, once `chat` has told the log: one the
   * conversation shows is done with, one the agent has yet to take in is shown
   * as sent, and one the host never took goes back into `composer` ahead of
   * what it holds. One whose fate `chat` cannot tell is kept for the next
   * connection.
   */
  async restore(
    machine: string,
    session: string,
    chat: LostPromptChat,
    composer: DraftComposer,
    drafts: PromptDrafts,
  ): Promise<void> {
    for (const one of this.#get(machine, session)) {
      const restoreOne = () => this.#restoreOne(machine, session, one, chat, composer, drafts);
      const flight = this.#flying.get(one.key);
      // The view that sent it may have closed while it was still storing images.
      if (flight) void flight.then(restoreOne, restoreOne);
      else await restoreOne();
    }
  }

  async #restoreOne(
    machine: string,
    session: string,
    one: Kept,
    chat: LostPromptChat,
    composer: DraftComposer,
    drafts: PromptDrafts,
  ): Promise<void> {
    if (!this.#isLeft(machine, session, one.key)) return;
    let fate: Awaited<ReturnType<SessionChat["fate"]>>;
    try {
      fate = await chat.fate(one.key, one.after ?? 0);
    } catch {
      return;
    }
    // Another view of the conversation may have settled it, or sent it
    // again, while this one asked.
    if (!this.#isLeft(machine, session, one.key)) return;
    const prompt = one.prompt ?? [{ type: "text" as const, text: one.text }];
    if (fate === "told") this.#settle(machine, session, one.key);
    else if (fate === "lost" && holdsText(prompt)) {
      this.#giveBack(machine, session, one.text, composer, drafts);
      this.#settle(machine, session, one.key);
    } else if (chat.show) {
      this.#firstKeys.set(prompt, one.key);
      this.#showing.add(one.key);
      try {
        await chat.show(prompt);
      } catch {
        // The connection ended first: the next one shows it.
      } finally {
        this.#showing.delete(one.key);
      }
    }
  }

  /** Whether the prompt is kept, and no view of the conversation is sending it. */
  #isLeft(machine: string, session: string, key: string): boolean {
    return (
      !this.#flying.has(key) &&
      !this.#showing.has(key) &&
      this.#get(machine, session).some((one) => one.key === key)
    );
  }

  /** Puts `text` into `composer` ahead of what it holds. */
  #giveBack(
    machine: string,
    session: string,
    text: string,
    composer: DraftComposer,
    drafts: PromptDrafts,
  ): void {
    if (text === "") return;
    composer.draft = composer.draft === "" ? text : `${text}\n\n${composer.draft}`;
    drafts.put(machine, session, composer.draft);
    drafts.share(machine, session, composer);
  }

  #settle(machine: string, session: string, key: string): void {
    this.#put(
      machine,
      session,
      this.#get(machine, session).filter((one) => one.key !== key),
    );
  }

  #key(machine: string, session: string): string {
    return `adroit.unsettled.${JSON.stringify([machine, session])}`;
  }

  #get(machine: string, session: string): Kept[] {
    const held = this.#memory.get(this.#key(machine, session));
    if (held) return held;
    try {
      const saved = this.storage?.getItem(this.#key(machine, session));
      if (saved == null) return [];
      const value: unknown = JSON.parse(saved);
      if (!Array.isArray(value)) return [];
      return value.filter(
        (one): one is Kept =>
          typeof one === "object" &&
          one !== null &&
          typeof one.key === "string" &&
          typeof one.text === "string" &&
          (one.prompt === undefined || Array.isArray(one.prompt)) &&
          (one.after === undefined || typeof one.after === "number"),
      );
    } catch {
      return [];
    }
  }

  #put(machine: string, session: string, kept: Kept[]): void {
    const key = this.#key(machine, session);
    this.#memory.set(key, kept);
    try {
      if (kept.length === 0) this.storage?.removeItem(key);
      else this.storage?.setItem(key, JSON.stringify(kept));
    } catch {
      // Kept in memory, it is lost only with the page.
    }
  }
}

/** Whether the composer, which holds text alone, can hold `prompt`. */
function holdsText(prompt: Prompt): boolean {
  return prompt.every((block) => block.type === "text");
}

function textOf(prompt: Prompt): string {
  return prompt.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}
