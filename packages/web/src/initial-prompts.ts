import type { ContentBlock, PromptResponse } from "@adroit-app/chat-core";
import { type SessionChat, unanswered } from "@next-adroit/chat";

/** A first prompt on its way to its session, as the session's conversation shows it. */
export interface FirstPrompt {
  readonly prompt: ContentBlock[];
  /** Resolves once the agent took the prompt in; rejects when it refused it. */
  readonly answer: Promise<PromptResponse>;
  /** The conversation is gone: a refusal to come is no longer its to show. */
  release(): void;
  /** The refused prompt was sent again or taken back: there is nothing left to show. */
  forget(): void;
}

interface Pending {
  prompt: ContentBlock[];
  key: string;
  sending: boolean;
  /** Refused where a conversation showed it, it is sent again only as the user asks. */
  refused: boolean;
  /** How many conversations show it, which then show its refusal too. */
  shown: number;
  answer: Promise<PromptResponse>;
  resolve(answer: PromptResponse): void;
  reject(error: unknown): void;
}

/** Delivering the first prompt belongs to starting a session, not opening a view. */
export class InitialPrompts {
  readonly #pending = new Map<string, Pending>();
  constructor(readonly key: () => string = () => crypto.randomUUID()) {}

  add(id: string, prompt: ContentBlock[]): void {
    if (prompt.length === 0) return;
    let resolve: Pending["resolve"] = () => {};
    let reject: Pending["reject"] = () => {};
    const answer = new Promise<PromptResponse>((taken, refused) => {
      resolve = taken;
      reject = refused;
    });
    // Refused after its conversation closed, it is no one's to hear.
    answer.catch(() => {});
    this.#pending.set(id, {
      prompt,
      key: this.key(),
      sending: false,
      refused: false,
      shown: 0,
      answer,
      resolve,
      reject,
    });
  }

  /** The prompt session `id` was started with, while it is on its way to the agent. */
  prompt(id: string): ContentBlock[] | undefined {
    const pending = this.#pending.get(id);
    return pending?.refused ? undefined : pending?.prompt;
  }

  /**
   * The same, or the one refused, for a conversation that shows how it fares
   * until it releases it.
   */
  show(id: string): FirstPrompt | undefined {
    const pending = this.#pending.get(id);
    if (!pending) return undefined;
    pending.shown += 1;
    let released = false;
    return {
      prompt: pending.prompt,
      answer: pending.answer,
      release() {
        if (released) return;
        released = true;
        pending.shown -= 1;
      },
      forget: () => {
        if (this.#pending.get(id) === pending) this.#pending.delete(id);
      },
    };
  }

  async flush(
    ready: readonly string[],
    send: (id: string, prompt: ContentBlock[], key: string) => Promise<PromptResponse>,
    failed: (error: unknown) => void = () => {},
  ): Promise<void> {
    await Promise.all(
      ready.map(async (id) => {
        const pending = this.#pending.get(id);
        if (!pending || pending.sending || pending.refused) return;
        pending.sending = true;
        try {
          const answer = await send(id, pending.prompt, pending.key);
          if (this.#pending.get(id) === pending) this.#pending.delete(id);
          pending.resolve(answer);
        } catch (error) {
          pending.sending = false;
          // The conversation offers to send a refused prompt again itself.
          if (pending.shown > 0 && !unanswered(error)) {
            pending.refused = true;
            pending.reject(error);
          } else failed(error);
        }
      }),
    );
  }
}

/**
 * `send` for a Chat that is handed `first` to show: handing it over waits for
 * the delivery already under way, and every other prompt is sent.
 */
export function joinFirst(first: FirstPrompt, send: SessionChat["prompt"]): SessionChat["prompt"] {
  let joined = false;
  return (request) => {
    if (joined || request.prompt !== first.prompt) return send(request);
    joined = true;
    return first.answer;
  };
}
