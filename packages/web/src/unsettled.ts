// A prompt sent as the link failed may or may not have reached the session.
// Its key and its words are kept for this window until that is known: the
// host's log tells whether it took the prompt, and one it never took goes
// back to the composer rather than being lost or sent twice. The composer
// holds text alone, so one that carries more is sent again whole instead,
// under the key it was sent with.

import type { PromptDelivery } from "@adroit-app/chat-core";
import { type SessionChat, unanswered } from "@next-adroit/chat";
import type { DraftComposer, DraftStorage, PromptDrafts } from "./prompt-drafts.ts";

interface Kept {
  key: string;
  text: string;
  /** The whole prompt, when it carries more than text. */
  prompt?: Parameters<SessionChat["prompt"]>[0]["prompt"];
  /** How the whole prompt was to reach the agent when sent during a turn. */
  delivery?: PromptDelivery;
}

export class UnsettledPrompts {
  /** Keys sent from this page and not yet answered, which no restore may take. */
  readonly #flying = new Set<string>();
  constructor(readonly storage?: DraftStorage) {}

  /** `send`, keeping each prompt until it is answered, or refused by the agent. */
  keep(machine: string, session: string, send: SessionChat["prompt"]): SessionChat["prompt"] {
    return async (request) => {
      const key = request.idempotencyKey;
      const text = request.prompt
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n");
      this.#put(machine, session, [
        ...this.#get(machine, session).filter((one) => one.key !== key),
        request.prompt.every((block) => block.type === "text")
          ? { key, text }
          : {
              key,
              text,
              prompt: request.prompt,
              ...(request.delivery ? { delivery: request.delivery } : {}),
            },
      ]);
      this.#flying.add(key);
      try {
        const answer = await send(request);
        this.#settle(machine, session, key);
        return answer;
      } catch (error) {
        if (!unanswered(error)) this.#settle(machine, session, key);
        throw error;
      } finally {
        this.#flying.delete(key);
      }
    };
  }

  /**
   * Settles each prompt lost on the way, once `chat` has told the log: one
   * the host took stays in the conversation, and one it never took goes back
   * into `composer` ahead of what it holds. One whose fate `chat` cannot tell
   * is kept for the next connection.
   */
  async restore(
    machine: string,
    session: string,
    chat: Pick<SessionChat, "took"> & Partial<Pick<SessionChat, "prompt">>,
    composer: DraftComposer,
    drafts: PromptDrafts,
  ): Promise<void> {
    for (const lost of this.#get(machine, session)) {
      if (this.#flying.has(lost.key)) continue;
      let took: boolean;
      try {
        took = await chat.took(lost.key);
      } catch {
        return;
      }
      // Another view of the conversation may have settled it, or sent it
      // again, while this one asked.
      if (
        this.#flying.has(lost.key) ||
        !this.#get(machine, session).some((one) => one.key === lost.key)
      )
        continue;
      if (!took && lost.prompt && chat.prompt) {
        const again = this.keep(machine, session, chat.prompt);
        void again({
          prompt: lost.prompt,
          idempotencyKey: lost.key,
          ...(lost.delivery ? { delivery: lost.delivery } : {}),
        }).catch((error: unknown) => {
          // Refused, it is settled: its words at least go back to be sent anew.
          if (!unanswered(error)) this.#giveBack(machine, session, lost.text, composer, drafts);
        });
        continue;
      }
      if (!took) this.#giveBack(machine, session, lost.text, composer, drafts);
      this.#settle(machine, session, lost.key);
    }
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
          (one.prompt === undefined || Array.isArray(one.prompt)),
      );
    } catch {
      return [];
    }
  }

  #put(machine: string, session: string, kept: Kept[]): void {
    try {
      const key = this.#key(machine, session);
      if (kept.length === 0) this.storage?.removeItem(key);
      else this.storage?.setItem(key, JSON.stringify(kept));
    } catch {
      // A window that cannot keep it loses only this safeguard.
    }
  }
}
