// What the details say of a conversation, read from the state the Chat keeps.

import {
  type AskRequest,
  type ChatConnection,
  type ChatEvent,
  type ChatState,
  type ContentBlock,
  imagesOf,
  initialState,
  money,
  reduce,
  sessionSettings,
  textOf,
} from "@adroit-app/chat-core";

export interface Digest {
  model: string | null;
  context: { used: number; size: number; share: number; cost: string | null } | null;
  /** What the agent waits on the user for; none while it waits on nothing. */
  waiting: string | null;
  prompts: { id: string; text: string }[];
  links: string[];
  images: { id: string; mimeType: string; data: string }[];
  subagents: { id: string; title: string; working: boolean }[];
  background: { kind: string; title: string }[];
}

export function conversationDigest(state: ChatState): Digest {
  const model = sessionSettings(state.configOptions).find((one) => one.category === "model");
  const context = state.context;
  const prompts: Digest["prompts"] = [];
  const links = new Set<string>();
  const images: Digest["images"] = [];
  let waiting: string | null = null;
  for (const entry of state.entries) {
    if (entry.kind === "ask") {
      if (entry.answer === null) waiting ??= asked(entry.ask);
      continue;
    }
    if (entry.kind === "tool") {
      for (const image of imagesOf(entry.content)) images.push({ id: entry.id, ...image });
      continue;
    }
    if (entry.kind !== "user" && entry.kind !== "agent") continue;
    if (entry.kind === "user") prompts.push({ id: entry.id, text: textOf(entry.content) });
    for (const link of linksIn(entry.content)) links.add(link);
    for (const image of imagesOf(entry.content)) images.push({ id: entry.id, ...image });
  }
  const tools = new Map(
    state.entries.flatMap((entry) => (entry.kind === "tool" ? [[entry.id, entry.title]] : [])),
  );
  const subagentTitle = (id: string) => {
    const subagent = state.subagents[id];
    return subagent?.title ?? subagent?.description ?? id;
  };
  return {
    model: model?.value ?? null,
    context:
      context === null
        ? null
        : {
            used: context.used,
            size: context.size,
            share: context.size > 0 ? context.used / context.size : 0,
            cost: context.cost === null ? null : money(context.cost),
          },
    waiting,
    prompts,
    links: [...links],
    images,
    subagents: Object.values(state.subagents).map((subagent) => ({
      id: subagent.sessionId,
      title: subagentTitle(subagent.sessionId),
      working: subagent.activity === "running",
    })),
    background: (state.background ?? []).map((work) => {
      if ("toolCallId" in work && typeof work.toolCallId === "string")
        return { kind: work.type, title: tools.get(work.toolCallId) ?? work.toolCallId };
      if ("terminalId" in work && typeof work.terminalId === "string")
        return {
          kind: work.type,
          title: state.terminals[work.terminalId]?.command ?? work.terminalId,
        };
      if ("sessionId" in work && typeof work.sessionId === "string")
        return { kind: work.type, title: subagentTitle(work.sessionId) };
      return { kind: work.type, title: work.type };
    }),
  };
}

function asked(ask: AskRequest): string {
  if (ask.type === "permission") return `Permission for ${ask.request.title}`;
  return ask.request.message;
}

const LINK = /https?:\/\/[^\s<>"'`)\]]+/g;

function linksIn(blocks: readonly ContentBlock[]): string[] {
  const found: string[] = [];
  for (const block of blocks) {
    if (block.type === "resource_link" && typeof block.uri === "string") found.push(block.uri);
    if (block.type !== "text" || typeof block.text !== "string") continue;
    for (const match of block.text.matchAll(LINK)) found.push(match[0].replace(/[.,;:!?]+$/, ""));
  }
  return found.filter((link) => /^https?:\/\//.test(link));
}

/**
 * Keeps its own reading of the conversation the Chat is connected to, and
 * tells subscribers its digest once a burst of updates has settled.
 */
export class ConversationWatch {
  #state: ChatState | undefined;
  /** The connection closed: nothing in the conversation is at work any more. */
  #closed = false;
  #digest: Digest | undefined;
  #scheduled = false;
  #asked = 0;
  readonly #seen = new Set<(digest: Digest) => void>();

  constructor(
    readonly schedule: (run: () => void) => void = (run) => {
      setTimeout(run, 250);
    },
  ) {}

  /** `connection`, telling this watch what it tells the Chat. */
  tee(connection: ChatConnection): ChatConnection {
    this.#state = initialState(connection.sessionId);
    this.#closed = false;
    this.#changed();
    const take = (event: ChatEvent) => {
      if (this.#state === undefined) return;
      this.#state = reduce(this.#state, event);
      this.#changed();
    };
    return {
      ...connection,
      connect: (client) =>
        connection.connect({
          sessionUpdate: (notification) => {
            client.sessionUpdate(notification);
            take({ type: "update", notification });
          },
          requestPermission: (request, signal) => {
            const id = `watched-${++this.#asked}`;
            take({ type: "permission-asked", id, request });
            return client.requestPermission(request, signal).finally(() => {
              take({ type: "ask-withdrawn", id });
            });
          },
          createElicitation: (request, signal) => {
            const id = `watched-${++this.#asked}`;
            take({ type: "elicitation-asked", id, request });
            return client.createElicitation(request, signal).finally(() => {
              take({ type: "ask-withdrawn", id });
            });
          },
          authStatus: (status) => client.authStatus?.(status),
          closed: (error) => {
            client.closed?.(error);
            this.#closed = true;
            this.#changed();
          },
        }),
    };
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
      if (this.#state === undefined) return;
      const read = conversationDigest(this.#state);
      const digest = this.#closed
        ? {
            ...read,
            subagents: read.subagents.map((one) => ({ ...one, working: false })),
            background: [],
          }
        : read;
      this.#digest = digest;
      for (const seen of this.#seen) seen(digest);
    });
  }
}
