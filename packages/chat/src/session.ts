// A session's stream (`session/<id>` on the link) as adroit-chat's
// ChatConnection. The stream carries the session host's envelopes as
// newline-ended JSON lines, cut wherever the link's messages fall
// (crates/protocol/src/session.rs).

import type {
  Activity,
  ChatClient,
  ChatConnection,
  ContentBlock,
  ContextBreakdown,
  CreateElicitationRequest,
  Delivering,
  DeliveryOutcome,
  EarlierHistory,
  McpChange,
  McpServer,
  PromptDelivery,
  PromptResponse,
  RequestPermissionRequest,
  SessionConfigOption,
  UpdateSessionNotification,
} from "@adroit-app/chat-core";

import { type NamedPeer, PeerMessages } from "./peer-messages.ts";
import type { ConversationReplay } from "./replay.ts";

/** The stream a session is spoken to over; a link's `Stream` is one. */
export interface Channel {
  send(message: Uint8Array): Promise<void>;
  /** The next message, or `undefined` once the host ended the stream. */
  recv(): Promise<Uint8Array | undefined>;
  close(): void;
}

/** A JSON-RPC message, as far as routing it needs. */
interface Message {
  jsonrpc: "2.0";
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** What the session host says on the stream. */
type Reply =
  | { op: "hello"; acp: { protocol: number; sdk: string }; session: string; read_only?: boolean }
  | { op: "entry"; seq: number; at: number; acp: Message }
  | { op: "truncated"; first: number }
  | { op: "caught_up"; last: number }
  | { op: "acp"; acp: Message }
  | { op: "already_answered"; id: unknown }
  | HostStatus
  | { op: "standing"; entries: Entry[] }
  | { op: "earlier"; entries: Entry[]; more: boolean };

/** Where the host's log ends, and whether it tells what stands from before an entry. */
interface HostStatus {
  op: "status";
  last: number;
  standing?: boolean;
}

/** An entry of the session's log, as the host numbers it. */
interface Entry {
  seq: number;
  at: number;
  acp: Message;
}

/** The agent's requests the chat answers; any other is the agent's alone. */
const QUESTIONS = new Set(["session/request_permission", "elicitation/create"]);

/** The id of the initialize this side asks, apart from the numbers prompts get. */
const INITIALIZE = "adroit-initialize";

/**
 * The most a line is sent in at once. The host reads the stream as bytes, so
 * a line may be cut anywhere; a link message holds at most 16 MiB, while a
 * prompt with images may be longer.
 */
const PIECE = 1 << 20;

/** The most entries asked for at once when the reader reaches back past what is held. */
const EARLIER_RUN = 200;

/**
 * How many of a conversation's latest entries it is opened with, and the most
 * that may have come since a saved copy for it to be gone on from: a chat is
 * drawn at its end, and what is older is asked for as the reader reaches it.
 */
const LATEST = 200;

/** The updates that add to what a terminal or a tool already put out. */
const OUTPUT_CHUNKS: readonly string[] = ["terminal_output_chunk", "tool_call_content_chunk"];

/** The most images read at once: each read holds one of the link's streams, which are limited. */
const READS_AT_ONCE = 4;

/**
 * The session's images on its machine: a prompt's are stored there before it
 * is sent, and the prompt links to them, so the log holds no image's bytes.
 */
export interface Blobs {
  /** Stores an image; resolves with its name and the `file:` URI it lies at. */
  put(mimeType: string, bytes: Uint8Array): Promise<{ name: string; uri: string }>;
  /** Reads back the image stored under `name`. */
  get(name: string): Promise<{ mimeType: string; bytes: Uint8Array }>;
  /** The name of the image `uri` links to, when it is one of the session's. */
  nameOf(uri: string): string | undefined;
}

/**
 * What became of a prompt whose answer never came: `lost`, as the host never
 * took it, or the agent holding it was cancelled or started anew before taking
 * it in; `waiting`, as the host took it and the conversation has yet to show
 * it; or `told` in the conversation.
 */
export type PromptFate = "lost" | "waiting" | "told";

type PromptRequest = Parameters<ChatConnection["prompt"]>[0] & {
  /**
   * The key the prompt was first sent under, when it is sent again: the agent
   * side runs it once, while the chat knows it by `idempotencyKey`.
   */
  sentAs?: string;
};

/** A session's chat connection, held until the page gives it up. */
export interface SessionChat extends ChatConnection {
  prompt(request: PromptRequest): Promise<PromptResponse>;
  readonly readOnly: boolean;
  /** The adapter can prepare a native terminal continuation. */
  readonly nativeTui: boolean;
  /** Waits for the current server replay and its rendered notifications. */
  replayed(): Promise<void>;
  /** Resolves after entries through this sequence have reached the chat client. */
  displayed(through: number): Promise<void>;
  /**
   * Where in the host's log to read from for what becomes of `prompt`, sent
   * now: after the last entry received, or before the first prompt that says
   * the same and was not yet taken in, as a message shows only what was said.
   */
  position(prompt: ContentBlock[]): number;
  /**
   * Resolves, once the log has been told up to now, what became of a prompt
   * sent under `idempotencyKey` when the log was at `after`; rejects when the
   * stream ends first, or the log no longer reaches back to `after`.
   */
  fate(idempotencyKey: string, after?: number): Promise<PromptFate>;
  /** Gives the stream up; the chat is told nothing more. */
  close(): void;
}

/**
 * Whether a request failed with no answer from the session: the stream ended
 * or could not carry it, so the request may or may not have been taken.
 */
export function unanswered(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return true;
  const data = (error as { data?: { unanswered?: unknown } }).data;
  return data?.unanswered === true;
}

export interface SessionChatOptions {
  /** Save lazily: a host can debounce copies of a long conversation. */
  history?(read: (maxUpdates?: number) => ConversationReplay): void;
  /**
   * A saved copy of the conversation to go on from: only what the host logged
   * after it is asked for. Left aside for the conversation's latest entries
   * when the host logged more than those since. Refused, with an error
   * `resumeRefused` tells, when the host's log does not go on from where the
   * copy ends.
   */
  resume?: ConversationReplay;
  /** Finds the session an agent sent a message to: a call names no more than its id or code. */
  peer?: NamedPeer;
}

const RESUME_REFUSED = "the host's log does not go on from the saved conversation";

/** Whether opening failed only because the saved copy could not be gone on from. */
export function resumeRefused(error: unknown): boolean {
  return error instanceof Error && error.message === RESUME_REFUSED;
}

/**
 * Subscribes to the session on `stream` from its latest entries, or from where
 * `options.resume` ends, and resolves once the host has said which session it
 * holds and what the agent can do. From a host that cannot tell what stands
 * from before them, it subscribes from the first entry instead.
 */
export async function sessionChat(
  stream: Channel,
  blobs?: Blobs,
  options: SessionChatOptions = {},
): Promise<SessionChat> {
  const session = new Session(stream, blobs, options);
  return session.open();
}

class Session {
  readonly #stream: Channel;
  readonly #blobs: Blobs | undefined;
  readonly #options: SessionChatOptions;
  readonly #shownUpdates = new WeakMap<UpdateSessionNotification, UpdateSessionNotification>();
  readonly #peers: PeerMessages;
  /** The images shown, by the URI the log links them by. */
  readonly #images = new Map<string, Promise<ContentBlock | undefined>>();
  /** Image reads waiting for one of the few the link may carry at once. */
  readonly #queued: Array<() => void> = [];
  #reading = 0;
  /** The updates being told, so they reach the chat in the order the log has them. */
  #telling: Promise<void> = Promise.resolve();
  /** The updates gathered to be told together, while nothing has been chained after them. */
  #batch: { client: ChatClient; notifications: UpdateSessionNotification[] } | null = null;
  #sessionId = "";
  #readOnly = false;
  /** The saved copy gone on from. */
  #copy: ConversationReplay | undefined;
  /** What the host said of its log before the conversation was asked for. */
  #status: HostStatus | undefined;
  /** What stands from before the oldest entry held: told first, but no part of the log's run. */
  #standing: Entry[] = [];
  /**
   * Where the output of terminals and tools among what stands lies in the
   * host's log: told again from history, it would be added to them twice.
   */
  #standingOutput = new Set<number>();
  /** How many of `#log`, from its first, `earlier` read back: what stands is told after them. */
  #readBack = 0;
  /** Every entry so far, so a chat that connects later is told all of it. */
  readonly #log: Message[] = [];
  /** Where each of `#log` lies in the host's log; 0 where a saved copy did not say. */
  readonly #seqs: number[] = [];
  /**
   * The first entry of the host's log held, so what is older is asked from
   * before it; null where a saved copy did not say.
   */
  #oldest: number | null = 1;
  /** Those asking for earlier entries, in the order the host answers them. */
  #earlierAnswers: Array<{
    resolve(answer: { entries: Entry[]; more: boolean }): void;
    reject(error: Error): void;
  }> = [];
  /** Every entry after this one was told; those up to it only where `earlier` reads them back. */
  #toldAfter = 0;
  /** The agent's questions no one has answered, by id. */
  readonly #open = new Map<string | number, Message>();
  /** Those already put to the connected chat, each withdrawn from it by its controller. */
  readonly #asked = new Map<string | number, AbortController>();
  #caughtUp = false;
  #received = 0;
  readonly #progress = new Set<() => void>();
  /** Given up by the page: nothing it receives matters any more. */
  #closed = false;
  #client: ChatClient | null = null;
  #ended: string | null | undefined;
  #next = 0;
  readonly #waiting = new Map<string | number, (message: Message) => void>();
  /** The line being sent, so the pieces of two lines never mix. */
  #sending: Promise<void> = Promise.resolve();
  /**
   * Prompts sent and not yet answered, in the order sent, each with the id
   * acp-adapter queues it under once its queue lists it.
   */
  #sent: Array<{ key: string; said: string; promptId?: string }> = [];
  /** The prompts the queue last listed. */
  #queue: HeldPrompt[] = [];
  /** What the agent is doing, as the host last told it; its log holds none of it. */
  #activity: Activity | null = null;

  constructor(stream: Channel, blobs: Blobs | undefined, options: SessionChatOptions) {
    this.#stream = stream;
    this.#blobs = blobs;
    this.#options = options;
    this.#peers = new PeerMessages(options.peer);
  }

  /** Takes up `copy` as what was told so far. */
  #goOnFrom(copy: ConversationReplay): void {
    this.#copy = copy;
    copy.updates.forEach((params, at) => {
      this.#log.push({
        jsonrpc: "2.0",
        method: "session/update",
        params: this.#peers.mark(params),
      });
      this.#seqs.push(copy.seqs?.[at] ?? 0);
    });
    this.#received = copy.through;
    this.#toldAfter = copy.through;
    this.#oldest = copy.seqs ? (copy.seqs[0] ?? copy.through + 1) : null;
  }

  /** Subscribes to as little of the log as the chat needs to open at its end. */
  async #subscribe(): Promise<void> {
    const resume = this.#options.resume;
    const latest = this.#status?.standing ? Math.max(1, this.#status.last - LATEST + 1) : 1;
    if (resume && resume.through + 1 >= latest) {
      this.#goOnFrom(resume);
    } else {
      this.#oldest = latest;
      this.#toldAfter = latest - 1;
    }
    if (this.#status?.standing && this.#oldest !== null && this.#oldest > 1) {
      await this.#send({ op: "standing", before: this.#oldest });
    }
    await this.#send({ op: "subscribe", from: this.#toldAfter + 1 });
  }

  /** The updates logged before those held, told a run at a time as the reader reaches them. */
  async #earlier(): Promise<EarlierHistory> {
    for (;;) {
      const before = this.#oldest;
      if (before === null || before <= 1) return { updates: [], more: false };
      const answer = await this.#askEarlier(before);
      this.#oldest = answer.more ? (answer.entries[0]?.seq ?? 1) : 1;
      const read = answer.entries.filter(
        (entry) =>
          entry.acp.method === "session/update" &&
          (entry.acp.params as UpdateSessionNotification).update.sessionUpdate !==
            "replay_complete",
      );
      const marked = this.#peers.markEarlier(
        read.map((entry) => entry.acp.params as UpdateSessionNotification),
      );
      const run = read.map((entry, at) => ({
        ...entry,
        acp: { ...entry.acp, params: marked[at] },
      }));
      for (const entry of run) this.#prefetch(entry.acp.params as UpdateSessionNotification);
      const updates = await Promise.all(
        run.map(async (entry) => {
          const update = entry.acp.params as UpdateSessionNotification;
          if (!this.#linksImage(update)) return update;
          const shown = await this.#shown(update);
          this.#shownUpdates.set(update, shown);
          return shown;
        }),
      ).then((shown) => shown.filter((_, at) => !this.#standingOutput.has(run[at]?.seq ?? 0)));
      this.#readBack += run.length;
      this.#log.unshift(...run.map((entry) => entry.acp));
      this.#seqs.unshift(...run.map((entry) => entry.seq));
      this.#historyChanged();
      if (updates.length > 0 || this.#oldest <= 1) {
        const begun = this.#begunBefore(run[0]?.seq ?? 0).map(
          (message) => message.params as UpdateSessionNotification,
        );
        return { updates: [...begun, ...updates], more: this.#oldest > 1 };
      }
    }
  }

  /**
   * What stands from before `seq`, where history read back begins: told first,
   * so that a turn or a tool begun before it is not shown after it.
   */
  #begunBefore(seq: number): Message[] {
    return this.#standing
      .filter((entry) => entry.seq < seq && !this.#standingOutput.has(entry.seq))
      .map((entry) => entry.acp);
  }

  #askEarlier(before: number): Promise<{ entries: Entry[]; more: boolean }> {
    if (this.#ended !== undefined) return Promise.reject(new Error("the session ended"));
    return new Promise((resolve, reject) => {
      this.#earlierAnswers.push({ resolve, reject });
      this.#send({ op: "earlier", before, most: EARLIER_RUN }).catch(reject);
    });
  }

  /** The host's log after `after`, read back from the host where it was not told. */
  async #logAfter(after: number): Promise<Message[]> {
    const read: Message[] = [];
    let before = this.#toldAfter + 1;
    while (before > after + 1) {
      const { entries } = await this.#askEarlier(before);
      const first = entries[0];
      if (!first) throw new Error("the log no longer reaches back to where the prompt may be");
      read.unshift(...entries.filter((entry) => entry.seq > after).map((entry) => entry.acp));
      before = first.seq;
    }
    // Taken last, as more may be told while the rest is read back.
    const told = this.#log.filter(
      (_, at) => (this.#seqs[at] ?? 0) > Math.max(after, this.#toldAfter),
    );
    return [...read, ...told];
  }

  async open(): Promise<SessionChat> {
    const hello = new Promise<string>((resolve) => {
      this.#hello = resolve;
    });
    const failed = new Promise<never>((_, reject) => {
      this.#failed = reject;
    });
    void this.#read();
    try {
      // Answered before `initialize`, as the host answers in order; a host
      // that does not answer it is told apart by that.
      await this.#send({ op: "status" });
      // The host already knows its capabilities; ask before it queues the log replay.
      const initialized = await Promise.race([
        this.#ask(INITIALIZE, "initialize", {
          protocolVersion: 2,
          clientInfo: { name: "adroit", version: "0.0.0" },
          capabilities: {},
        }),
        failed,
      ]);
      await this.#subscribe();
      this.#sessionId = await Promise.race([hello, failed]);
      // Waited for where it is short, so the chat is told it at once and does
      // not reach for earlier history to fill a view about to be filled.
      if (this.#copy || this.#toldAfter > 0) await Promise.race([this.#resumed, failed]);
      return this.#connection(initialized as Initialized);
    } catch (error) {
      this.#close();
      throw error;
    }
  }

  #hello: (session: string) => void = () => {};
  #resume: { resolve(): void; reject(error: Error): void } | undefined;
  /** Settles once the host has told what it was asked for, or that nothing follows a saved copy. */
  readonly #resumed = new Promise<void>((resolve, reject) => {
    this.#resume = { resolve, reject };
  });
  #failed: (error: Error) => void = () => {};

  #connection(initialized: Initialized): SessionChat {
    const capabilities = initialized.capabilities?.session;
    const extensions = initialized._meta?.acpAdapter !== undefined;
    const delivering = initialized._meta?.acpAdapter?.delivery;
    return {
      sessionId: this.#sessionId,
      readOnly: this.#readOnly,
      nativeTui: initialized._meta?.acpAdapter?.tui === 1,
      replayed: async () => {
        while (!this.#caughtUp) {
          if (this.#ended !== undefined)
            throw new Error("the session ended before its replay completed");
          await new Promise<void>((resolve) => this.#progress.add(resolve));
        }
        await this.#telling;
      },
      displayed: async (through) => {
        while (this.#received < through) {
          if (this.#ended !== undefined)
            throw new Error("the session ended before its completion was displayed");
          await new Promise<void>((resolve) => this.#progress.add(resolve));
        }
        await this.#telling;
      },
      position: (prompt) => {
        const said = contentKey(prompt);
        const first = promptsIn(this.#log).find(
          (one) => one.said === said && !one.taken && !one.dropped,
        );
        return first ? (this.#seqs[first.at] ?? 1) - 1 : this.#received;
      },

      fate: async (key, after = 0) => {
        while (!this.#caughtUp) {
          if (this.#ended !== undefined)
            throw new Error("the session ended before its log was told");
          await new Promise<void>((resolve) => this.#progress.add(resolve));
        }
        return fateOf(key, await this.#logAfter(after), this.#queue);
      },
      abilities: extensions
        ? { withdraw: true, ...(delivering ? { delivery: delivering } : {}) }
        : {},
      promptCapabilities: { image: capabilities?.prompt?.image != null },
      ...(!this.#readOnly && capabilities?.title != null
        ? {
            setTitle: async (title: string) => {
              await this.#request("session/set_title", { sessionId: this.#sessionId, title });
            },
          }
        : {}),
      ...(!this.#readOnly
        ? {
            setConfigOption: async (configId: string, value: string | boolean) => {
              const answer = await this.#request("session/set_config_option", {
                sessionId: this.#sessionId,
                configId,
                type: typeof value === "boolean" ? "boolean" : "id",
                value,
              });
              return (answer as { configOptions: SessionConfigOption[] }).configOptions;
            },
          }
        : {}),
      ...(!this.#readOnly && initialized._meta?.acpAdapter?.contextBreakdown === 1
        ? {
            readContext: () =>
              this.#request("_acp-adapter/session/context", {
                sessionId: this.#sessionId,
              }) as Promise<ContextBreakdown>,
          }
        : {}),
      ...(!this.#readOnly && initialized._meta?.acpAdapter?.mcp === 1
        ? {
            mcp: {
              list: async () => {
                const told = await this.#request("_acp-adapter/session/mcp", {
                  sessionId: this.#sessionId,
                });
                return (told as { servers: McpServer[] }).servers;
              },
              change: (server: string, change: McpChange) =>
                this.#request("_acp-adapter/session/mcp/change", {
                  ...change,
                  sessionId: this.#sessionId,
                  server,
                }) as Promise<{ signInUrl?: string }>,
            },
          }
        : {}),
      prompt: ({ prompt, idempotencyKey, delivery, sentAs }) => {
        if (this.#readOnly) return Promise.reject(new Error("the session is stopped"));
        const send = (content: ContentBlock[]) => {
          const submission = { key: idempotencyKey, said: JSON.stringify(content) };
          this.#sent.push(submission);
          // The queue listed it when it was first sent, and will not again.
          if (sentAs !== undefined) this.#queueChanged({ prompts: this.#queue });
          return (
            this.#request("session/prompt", {
              sessionId: this.#sessionId,
              prompt: content,
              idempotencyKey: sentAs ?? idempotencyKey,
              ...(delivery && extensions ? { _meta: { acpAdapter: { delivery } } } : {}),
            }) as Promise<PromptResponse>
          ).finally(() => {
            this.#sent = this.#sent.filter((sent) => sent !== submission);
          });
        };
        // Sent at once when there is nothing to store, so a cancel asked
        // right after it cannot reach the agent first.
        return this.#blobs && prompt.some(isImage) ? this.#stored(prompt).then(send) : send(prompt);
      },
      cancel: () =>
        this.#send({
          op: "acp",
          acp: { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: this.#sessionId } },
        }),
      ...(extensions
        ? {
            withdraw: async (key: string) => {
              const promptId = this.#promptId(key);
              if (promptId === undefined) return false;
              const answer = (await this.#request("_acp-adapter/queue/remove", {
                sessionId: this.#sessionId,
                promptId,
              })) as { removed?: unknown };
              return answer.removed === true;
            },
            deliver: async (key: string, delivery: PromptDelivery): Promise<DeliveryOutcome> => {
              const promptId = this.#promptId(key);
              if (promptId === undefined) return "absent";
              const answer = (await this.#request("_acp-adapter/queue/deliver", {
                sessionId: this.#sessionId,
                promptId,
                delivery,
              })) as { status: DeliveryOutcome };
              return answer.status;
            },
          }
        : {}),
      earlier: () => this.#earlier(),
      connect: (client) => this.#connect(client),
      close: () => this.#close(),
    };
  }

  #connect(client: ChatClient): () => void {
    this.#client = client;
    this.#withdrawAll();
    const told = [
      ...this.#begunBefore(this.#readBack > 0 ? (this.#seqs[0] ?? 0) : 0),
      ...this.#log
        .slice(0, this.#readBack)
        .filter((_, at) => !this.#standingOutput.has(this.#seqs[at] ?? 0)),
      ...this.#standing.map((entry) => entry.acp),
      ...this.#log.slice(this.#readBack),
    ];
    for (const message of told) {
      if (message.method === "session/update") this.#update(message);
    }
    if (this.#activity) this.#tellActivity();
    if (this.#caughtUp) this.#askOpen();
    this.#finishReplay();
    if (this.#ended !== undefined) client.closed?.(this.#ended);
    return () => {
      if (this.#client === client) this.#client = null;
    };
  }

  async #read(): Promise<void> {
    const decoder = new TextDecoder();
    let partial = "";
    for (;;) {
      let message: Uint8Array | undefined;
      try {
        message = await this.#stream.recv();
      } catch (error) {
        this.#end(String(error));
        return;
      }
      if (message === undefined || this.#closed) {
        this.#end(null);
        return;
      }
      partial += decoder.decode(message, { stream: true });
      let at = partial.indexOf("\n");
      while (at >= 0) {
        this.#receive(JSON.parse(partial.slice(0, at)) as Reply);
        partial = partial.slice(at + 1);
        at = partial.indexOf("\n");
      }
    }
  }

  #receive(reply: Reply): void {
    switch (reply.op) {
      case "hello":
        this.#sessionId = reply.session;
        this.#readOnly = reply.read_only === true;
        this.#hello(reply.session);
        return;
      case "entry":
        this.#entry(this.#marked(reply.acp), reply.seq);
        this.#received = Math.max(this.#received, reply.seq);
        this.#historyChanged();
        for (const ready of this.#progress) ready();
        this.#progress.clear();
        return;
      case "truncated":
        this.#toldAfter = reply.first - 1;
        if (this.#copy) this.#refuse();
        return;
      case "status":
        this.#status = reply;
        return;
      case "standing":
        this.#standing = reply.entries.map((entry) => ({
          ...entry,
          acp: this.#marked(entry.acp),
        }));
        this.#standingOutput = new Set(
          reply.entries
            .filter((entry) =>
              OUTPUT_CHUNKS.includes(
                (entry.acp.params as UpdateSessionNotification).update.sessionUpdate,
              ),
            )
            .map((entry) => entry.seq),
        );
        return;
      case "earlier":
        this.#earlierAnswers.shift()?.resolve(reply);
        return;
      case "caught_up":
        if (
          this.#copy &&
          !this.#caughtUp &&
          (reply.last < this.#copy.through || this.#sessionId !== this.#copy.sessionId)
        ) {
          this.#refuse();
          return;
        }
        this.#resume?.resolve();
        this.#caughtUp = true;
        this.#historyChanged();
        for (const ready of this.#progress) ready();
        this.#progress.clear();
        this.#askOpen();
        this.#finishReplay();
        return;
      case "acp":
        if (reply.acp.method === "_acp-adapter/session/activity") {
          this.#activity = (reply.acp.params as { activity: Activity | null }).activity;
          this.#tellActivity();
          return;
        }
        if (reply.acp.id !== undefined) {
          this.#waiting.get(reply.acp.id)?.(reply.acp);
          this.#waiting.delete(reply.acp.id);
        }
        return;
      default:
        return;
    }
  }

  /** A logged update, told as a message between sessions where it is one. */
  #marked(message: Message): Message {
    if (message.method !== "session/update") return message;
    return { ...message, params: this.#peers.mark(message.params as UpdateSessionNotification) };
  }

  /** Gives up on going on from the saved copy: what it holds is not followed by what comes. */
  #refuse(): void {
    this.#resume?.reject(new Error(RESUME_REFUSED));
    this.#close();
  }

  #entry(message: Message, seq: number): void {
    this.#log.push(message);
    this.#seqs.push(seq);
    const cancelled = cancelledRequest(message);
    if (cancelled !== undefined) {
      this.#open.delete(cancelled);
      this.#asked.get(cancelled)?.abort();
      this.#asked.delete(cancelled);
    } else if (message.method === "session/update") {
      this.#prefetch(message.params as UpdateSessionNotification);
      this.#update(message);
    } else if (message.method === "_acp-adapter/queue/changed") {
      this.#queueChanged(message.params as { prompts?: HeldPrompt[] });
    } else if (message.method !== undefined && QUESTIONS.has(message.method)) {
      if (message.id === undefined) return;
      this.#open.set(message.id, message);
      if (this.#caughtUp) this.#askOpen();
    } else if (message.method === undefined && message.id !== undefined) {
      // An answer to one of the agent's questions, from whichever client.
      this.#open.delete(message.id);
      this.#asked.get(message.id)?.abort();
      this.#asked.delete(message.id);
    }
  }

  #historyChanged(): void {
    if (!this.#caughtUp) return;
    try {
      this.#options.history?.((maxUpdates = Number.POSITIVE_INFINITY) => {
        const updates: UpdateSessionNotification[] = [];
        const seqs: number[] = [];
        for (let at = this.#log.length - 1; at >= 0 && updates.length < maxUpdates; at--) {
          const message = this.#log[at];
          if (message?.method !== "session/update") continue;
          const update = message.params as UpdateSessionNotification;
          updates.push(this.#shownUpdates.get(update) ?? update);
          seqs.push(this.#seqs[at] ?? 0);
        }
        const placed = seqs.every((seq) => seq > 0);
        return {
          sessionId: this.#sessionId,
          through: this.#received,
          stopped: this.#readOnly,
          updates: updates.reverse(),
          ...(placed ? { seqs: seqs.reverse() } : {}),
        };
      });
    } catch {
      // An optional browser cache must never interrupt the live conversation.
    }
  }

  /**
   * Gives each prompt sent the id the queue lists it under: the queue holds
   * no key, so a new id goes to the earliest prompt sent without one that
   * says the same, and one that says what none was sent as stays unknown,
   * as a guess could change another prompt.
   */
  #queueChanged({ prompts = [] }: { prompts?: HeldPrompt[] }): void {
    this.#queue = prompts;
    const known = new Set(this.#sent.map((sent) => sent.promptId));
    for (const held of prompts) {
      if (known.has(held.promptId)) continue;
      const said = JSON.stringify(held.prompt);
      const sent = this.#sent.find((one) => one.promptId === undefined && one.said === said);
      if (sent) sent.promptId = held.promptId;
    }
    this.#client?.queueChanged?.(
      prompts.flatMap((held) => {
        const sent = this.#sent.find((one) => one.promptId === held.promptId);
        return sent && held.delivery ? [{ idempotencyKey: sent.key, delivery: held.delivery }] : [];
      }),
    );
  }

  #promptId(key: string): string | undefined {
    return this.#sent.find((sent) => sent.key === key)?.promptId;
  }

  #update(message: Message): void {
    // Captured now: a chat that connects later is told the whole log anew.
    const client = this.#client;
    if (!client) return;
    const notification = message.params as UpdateSessionNotification;
    const batch = this.#batch;
    if (batch && batch.client === client) {
      batch.notifications.push(notification);
      return;
    }
    const next = { client, notifications: [notification] };
    this.#batch = next;
    this.#telling = this.#telling.then(async () => {
      if (this.#batch === next) this.#batch = null;
      // Told in runs: the chat draws once for a run, where an update told a
      // microtask apart from the last costs a drawing of its own. A run ends
      // before an update whose images must be read, so what precedes them is
      // not held back while they load.
      let run: UpdateSessionNotification[] = [];
      const tell = () => {
        const told = run;
        run = [];
        for (const one of told) {
          if (this.#client !== client) return false;
          client.sessionUpdate(one);
        }
        return this.#client === client;
      };
      for (const one of next.notifications) {
        if (!this.#linksImage(one)) {
          run.push(one);
          continue;
        }
        if (!tell()) return;
        // One message's images at a time: each read holds a stream of the
        // link, which refuses streams beyond its limit.
        const shown = await this.#shown(one);
        this.#shownUpdates.set(one, shown);
        run.push(shown);
        this.#historyChanged();
      }
      tell();
    });
  }

  /** Starts reading the update's images now, so telling it later need not wait on each in turn. */
  #prefetch(notification: UpdateSessionNotification): void {
    const content = (notification.update as { content?: unknown }).content;
    if (content === undefined) return;
    for (const block of Array.isArray(content) ? content : [content]) void this.#image(block);
  }

  #linksImage(notification: UpdateSessionNotification): boolean {
    const content = (notification.update as { content?: unknown }).content;
    if (content === undefined) return false;
    const blocks = Array.isArray(content) ? content : [content];
    return blocks.some((block) => this.#imageName(block) !== undefined);
  }

  /** Chains `step` after everything being told, so no later update joins a batch before it. */
  #after(step: () => void): void {
    this.#batch = null;
    this.#telling = this.#telling.then(step);
  }

  /** Tells what the agent is doing in its turn: a chat not yet told the agent runs drops it. */
  #tellActivity(): void {
    const client = this.#client;
    const activity = this.#activity;
    this.#after(() => {
      if (this.#client === client) client?.activityChanged?.(activity);
    });
  }

  /** The prompt with each image stored on the machine and linked to. */
  async #stored(prompt: ContentBlock[]): Promise<ContentBlock[]> {
    const blobs = this.#blobs;
    if (!blobs) return prompt;
    return Promise.all(
      prompt.map(async (block): Promise<ContentBlock> => {
        const image = block as { type: string; data?: unknown; mimeType?: unknown };
        if (image.type !== "image" || typeof image.data !== "string" || !image.data) return block;
        const mimeType = String(image.mimeType);
        const bytes = fromBase64(image.data);
        const { name, uri } = await blobs.put(mimeType, bytes);
        return { type: "resource_link", name, uri, mimeType, size: bytes.length };
      }),
    );
  }

  /** The update with each link to one of the session's images made the image again. */
  async #shown(notification: UpdateSessionNotification): Promise<UpdateSessionNotification> {
    const content = (notification.update as { content?: unknown }).content;
    if (content === undefined) return notification;
    const shown = Array.isArray(content)
      ? await Promise.all(content.map((block) => this.#image(block)))
      : await this.#image(content);
    return {
      ...notification,
      update: { ...notification.update, content: shown },
    } as UpdateSessionNotification;
  }

  async #image(block: unknown): Promise<unknown> {
    const name = this.#imageName(block);
    if (name === undefined) return block;
    const uri = (block as { uri: string }).uri;
    let image = this.#images.get(uri);
    if (!image) {
      image = this.#fetch(name, uri);
      this.#images.set(uri, image);
    }
    return (await image) ?? block;
  }

  /** The name of the session's image `block` links to, if it links to one. */
  #imageName(block: unknown): string | undefined {
    const link = block as { type?: string; uri?: unknown };
    if (link.type !== "resource_link" || typeof link.uri !== "string") return undefined;
    return this.#blobs?.nameOf(link.uri);
  }

  async #fetch(name: string, uri: string): Promise<ContentBlock | undefined> {
    while (this.#reading >= READS_AT_ONCE) await new Promise<void>((go) => this.#queued.push(go));
    if (this.#closed) {
      this.#queued.shift()?.();
      return undefined;
    }
    this.#reading += 1;
    try {
      const { mimeType, bytes } = await (this.#blobs as Blobs).get(name);
      return { type: "image", mimeType, data: toBase64(bytes), uri };
    } catch {
      // Shown as the link it is: the image may have been removed.
      this.#images.delete(uri);
      return undefined;
    } finally {
      this.#reading -= 1;
      this.#queued.shift()?.();
    }
  }

  /**
   * Puts each open question to the chat that has not been asked it, once the
   * updates before it were told: a question names a tool call the chat must
   * already hold where the log has it.
   */
  #askOpen(): void {
    this.#after(() => this.#askNow());
  }

  #finishReplay(): void {
    const client = this.#client;
    if (!this.#readOnly || !this.#caughtUp || !client) return;
    this.#after(() => {
      if (this.#client === client) client.closed?.(null);
    });
  }

  #askNow(): void {
    const client = this.#client;
    if (!client || this.#readOnly) return;
    for (const [id, question] of this.#open) {
      if (this.#asked.has(id)) continue;
      const withdrawn = new AbortController();
      this.#asked.set(id, withdrawn);
      // The chat may answer after someone else did, and the agent may have
      // asked again under the same id since: only this question is answered.
      // One withdrawn from the chat is answered by no one here: it stays open
      // for the next chat, or for another client.
      const answer = (result: unknown) => {
        if (withdrawn.signal.aborted) return;
        if (this.#open.get(id) !== question) return;
        void this.#send({ op: "acp", acp: { jsonrpc: "2.0", id, result } });
      };
      if (question.method === "session/request_permission") {
        client
          .requestPermission(question.params as RequestPermissionRequest, withdrawn.signal)
          .then(answer, () => answer({ outcome: { outcome: "cancelled" } }));
      } else {
        client
          .createElicitation(question.params as CreateElicitationRequest, withdrawn.signal)
          .then(answer, () => answer({ action: "cancel" }));
      }
    }
  }

  /** Takes back every question put to the chat, as it no longer answers them. */
  #withdrawAll(): void {
    for (const withdrawn of this.#asked.values()) withdrawn.abort();
    this.#asked.clear();
  }

  #close(): void {
    this.#client = null;
    this.#withdrawAll();
    this.#closed = true;
    this.#end(null);
  }

  #end(error: string | null): void {
    if (this.#ended !== undefined) return;
    this.#ended = error;
    for (const ready of this.#progress) ready();
    this.#progress.clear();
    this.#failed(new Error(error ?? "the session ended"));
    for (const [, resolve] of this.#waiting) {
      resolve({ jsonrpc: "2.0", error: unansweredError(error) });
    }
    this.#waiting.clear();
    this.#client?.closed?.(error);
    for (const asked of this.#earlierAnswers) asked.reject(new Error(error ?? "the session ended"));
    this.#earlierAnswers = [];
    this.#stream.close();
  }

  #request(method: string, params: unknown): Promise<unknown> {
    this.#next += 1;
    return this.#ask(this.#next, method, params);
  }

  async #ask(id: string | number, method: string, params: unknown): Promise<unknown> {
    // No answer can come any more, whether or not the stream says so.
    if (this.#ended !== undefined) throw unansweredError(this.#ended);
    const answered = new Promise<Message>((resolve) => this.#waiting.set(id, resolve));
    await this.#send({ op: "acp", acp: { jsonrpc: "2.0", id, method, params } });
    const answer = await answered;
    if (answer.error) throw answer.error;
    return answer.result;
  }

  #send(request: unknown): Promise<void> {
    const line = new TextEncoder().encode(`${JSON.stringify(request)}\n`);
    const sent = this.#sending.then(async () => {
      for (let at = 0; at < line.length; at += PIECE) {
        await this.#stream.send(line.subarray(at, at + PIECE));
      }
    });
    // A line that failed to go leaves the stream to fail the next one too.
    this.#sending = sent.catch(() => {});
    return sent;
  }
}

function unansweredError(error: string | null): NonNullable<Message["error"]> {
  return {
    code: -32603,
    message: error ?? "the session ended",
    data: { unanswered: true },
  };
}

/** What a log tells of a prompt: a message may have shown it, or the agent holding it let go of it. */
interface LoggedPrompt {
  key: unknown;
  said: string;
  /** Where in the log it was first sent. */
  at: number;
  taken: boolean;
  dropped: boolean;
}

/** The prompts `log` holds, in the order first sent, each with what became of it. */
function promptsIn(log: Message[]): LoggedPrompt[] {
  const sent = new Map<unknown, LoggedPrompt>();
  log.forEach((message, at) => {
    const update = updateOf(message);
    if (message.method === "session/prompt") {
      const asked = message.params as { idempotencyKey?: unknown; prompt?: unknown };
      const key = asked.idempotencyKey ?? message;
      const before = sent.get(key);
      if (!before) {
        const said = contentKey(asked.prompt);
        sent.set(key, { key, said, at, taken: false, dropped: false });
      } else if (!before.taken) before.dropped = false;
    } else if (
      message.method === "session/cancel" ||
      // An agent started anew replays its history, and holds no prompt sent before.
      update?.sessionUpdate === "replay_complete"
    ) {
      for (const one of sent.values()) one.dropped = true;
    } else if (update?.sessionUpdate === "user_message") {
      // The message names no prompt: it stands for one that says the same,
      // rather one the agent still held than one dropped.
      const said = contentKey(update.content);
      const same = [...sent.values()].filter((one) => !one.taken && one.said === said);
      const taken = same.find((one) => !one.dropped) ?? same[0];
      if (taken) taken.taken = true;
    }
  });
  return [...sent.values()];
}

function fateOf(key: string, log: Message[], queue: HeldPrompt[]): PromptFate {
  const one = promptsIn(log).find((prompt) => prompt.key === key);
  if (!one) return "lost";
  if (one.dropped) return one.taken ? "told" : "lost";
  // The message may stand for a prompt sent before this log: one still queued was not taken in.
  const queued = queue.some((held) => contentKey(held.prompt) === one.said);
  return one.taken && !queued ? "told" : "waiting";
}

function updateOf(message: Message): UpdateSessionNotification["update"] | undefined {
  if (message.method !== "session/update") return undefined;
  return (message.params as UpdateSessionNotification).update;
}

/** What `content` says, whatever order or optional fields its blocks are written with. */
function contentKey(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return JSON.stringify(
    content.map((block: { type?: unknown; text?: unknown; uri?: unknown; data?: unknown }) => [
      block.type,
      block.text ?? block.uri ?? block.data ?? block,
    ]),
  );
}

function cancelledRequest(message: Message): string | number | undefined {
  if (message.id !== undefined) return;
  if (message.method === "proxy/successor") return cancelledRequest(message.params as Message);
  if (message.method !== "$/cancel_request") return;
  const id = (message.params as { requestId?: unknown } | undefined)?.requestId;
  return typeof id === "string" || typeof id === "number" ? id : undefined;
}

/** What `initialize` answers, as far as the chat reads it. */
interface Initialized {
  capabilities?: { session?: { prompt?: { image?: unknown }; title?: unknown } };
  _meta?: {
    acpAdapter?: {
      tui?: unknown;
      contextBreakdown?: unknown;
      mcp?: unknown;
      delivery?: Delivering;
    };
  };
}

/** A prompt acp-adapter's queue holds, as `_acp-adapter/queue/changed` lists it. */
interface HeldPrompt {
  promptId: string;
  prompt: unknown;
  delivery?: PromptDelivery;
}

function fromBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  // In pieces: one call with every byte as an argument overflows the stack.
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

function isImage(block: ContentBlock): boolean {
  return block.type === "image";
}
