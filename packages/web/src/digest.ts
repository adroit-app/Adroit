// What the details say of a conversation, read from the state the Chat keeps.

import {
  type AskEntry,
  askSubject,
  type ChatState,
  imagesOf,
  money,
  sessionSettings,
} from "@adroit-app/chat-core";
import { type Work, workOf } from "./activity.ts";
import { type AskedPrompt, askedPrompts } from "./asked-prompts.ts";
import { type ConversationLink, conversationLinks } from "./conversation-links.ts";

/** A question or a permission the agent waits on the user for. */
export interface Waiting {
  permission: boolean;
  /** The command, what it asks to do, or the question. */
  about: string;
  entry: string;
  /** When it asked, in ms since the epoch; none when not known. */
  at: number | null;
}

export interface Digest {
  model: string | null;
  /** None unless the agent told both its use and its size. */
  context: { used: number; size: number; share: number; cost: string | null } | null;
  /** What the agent is at, by the last tool call under way. */
  doing: string | null;
  /** What the agent waits on the user for first; none while it waits on nothing. */
  waiting: Waiting | null;
  prompts: AskedPrompt[];
  links: ConversationLink[];
  images: { id: string; mimeType: string; data: string }[];
  /** What the agent's subagents, shells and other background work did and do. */
  work: Work[];
}

/** What `state` holds at `now`; `closed`, nothing in it is at work any more. */
export function conversationDigest(
  state: ChatState,
  now: number = Date.now(),
  closed = false,
): Digest {
  const model = sessionSettings(state.configOptions).find((one) => one.category === "model");
  const context = state.context;
  const images: Digest["images"] = [];
  let waiting: Waiting | null = null;
  let doing: string | null = null;
  for (const entry of state.entries) {
    if (entry.kind === "ask") {
      if (entry.answer === null) waiting ??= asked(entry, state);
      continue;
    }
    if (entry.kind === "tool") {
      if (!closed && (entry.status === "pending" || entry.status === "in_progress"))
        doing = entry.title;
      for (const image of imagesOf(entry.content)) images.push({ id: entry.id, ...image });
      continue;
    }
    if (entry.kind !== "user" && entry.kind !== "agent") continue;
    for (const image of imagesOf(entry.content)) images.push({ id: entry.id, ...image });
  }
  return {
    model: model?.value ?? null,
    context:
      context === null || context.used === null || context.size === null
        ? null
        : {
            used: context.used,
            size: context.size,
            share: context.size > 0 ? context.used / context.size : 0,
            cost: context.cost === null ? null : money(context.cost),
          },
    doing,
    waiting,
    prompts: askedPrompts(state).map((one) =>
      closed && one.outcome === "running" ? { ...one, outcome: null } : one,
    ),
    links: conversationLinks(state),
    images,
    work: workOf(state, now, closed),
  };
}

function asked(entry: AskEntry, state: ChatState): Waiting {
  const { ask } = entry;
  return {
    permission: ask.type === "permission",
    about:
      ask.type === "permission"
        ? askSubject(entry, state) || ask.request.title
        : ask.request.message,
    entry: entry.id,
    at: entry.at ?? null,
  };
}

/** The part of `<adroit-chat>` a watch follows: it says when its controller is another. */
export interface WatchedChat {
  readonly controller: {
    readonly state: ChatState;
    readonly closed: AbortSignal;
    subscribe(listener: () => void): () => void;
  } | null;
  addEventListener(type: "controller-change", listener: () => void): void;
}

/**
 * Follows the conversation a Chat shows, and tells subscribers its digest
 * once a burst of updates has settled.
 */
export class ConversationWatch {
  #chat: WatchedChat | undefined;
  #unsubscribe: (() => void) | undefined;
  #digest: Digest | undefined;
  #scheduled = false;
  readonly #seen = new Set<(digest: Digest) => void>();

  constructor(
    readonly schedule: (run: () => void) => void = (run) => {
      setTimeout(run, 250);
    },
  ) {}

  /** Follows `chat`, through every session it is connected to. */
  follow(chat: WatchedChat): void {
    this.#chat = chat;
    chat.addEventListener("controller-change", () => this.#take());
    this.#take();
  }

  #take(): void {
    this.#unsubscribe?.();
    const controller = this.#chat?.controller;
    this.#unsubscribe = controller?.subscribe(() => this.#changed());
    controller?.closed.addEventListener("abort", () => this.#changed(), { once: true });
    if (controller) this.#changed();
  }

  /** Calls `seen` with each digest, the last one first; returns a function that stops it. */
  subscribe(seen: (digest: Digest) => void): () => void {
    this.#seen.add(seen);
    if (this.#digest !== undefined) seen(this.#digest);
    return () => this.#seen.delete(seen);
  }

  #changed(): void {
    if (this.#scheduled) return;
    this.#scheduled = true;
    this.schedule(() => {
      this.#scheduled = false;
      const controller = this.#chat?.controller;
      if (!controller) return;
      const digest = conversationDigest(controller.state, Date.now(), controller.closed.aborted);
      this.#digest = digest;
      for (const seen of this.#seen) seen(digest);
    });
  }
}
