// A session's stream (`session/<id>` on the link) as adroit-chat's
// ChatConnection. The stream carries the session host's envelopes as
// newline-ended JSON lines, cut wherever the link's messages fall
// (crates/protocol/src/session.rs).

import type {
  ChatClient,
  ChatConnection,
  ContentBlock,
  CreateElicitationRequest,
  PromptResponse,
  RequestPermissionRequest,
  UpdateSessionNotification,
} from "@adroit-app/chat-core";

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
  | { op: "hello"; acp: { protocol: number; sdk: string }; session: string }
  | { op: "entry"; seq: number; at: number; acp: Message }
  | { op: "truncated"; first: number }
  | { op: "caught_up"; last: number }
  | { op: "acp"; acp: Message }
  | { op: "already_answered"; id: unknown };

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

/** A session's chat connection, held until the page gives it up. */
export interface SessionChat extends ChatConnection {
  /** Gives the stream up; the chat is told nothing more. */
  close(): void;
}

/**
 * Subscribes to the session on `stream` from its first entry and resolves
 * once the host has said which session it holds and what the agent can do.
 */
export async function sessionChat(stream: Channel): Promise<SessionChat> {
  const session = new Session(stream);
  return session.open();
}

class Session {
  readonly #stream: Channel;
  #sessionId = "";
  /** Every entry so far, so a chat that connects later is told all of it. */
  readonly #log: Message[] = [];
  /** The agent's questions no one has answered, by id. */
  readonly #open = new Map<string | number, Message>();
  /** Those already put to the connected chat. */
  readonly #asked = new Set<string | number>();
  #caughtUp = false;
  /** Given up by the page: nothing it receives matters any more. */
  #closed = false;
  #client: ChatClient | null = null;
  #ended: string | null | undefined;
  #next = 0;
  readonly #waiting = new Map<string | number, (message: Message) => void>();
  /** The line being sent, so the pieces of two lines never mix. */
  #sending: Promise<void> = Promise.resolve();

  constructor(stream: Channel) {
    this.#stream = stream;
  }

  async open(): Promise<SessionChat> {
    const hello = new Promise<string>((resolve, reject) => {
      this.#hello = resolve;
      this.#failed = reject;
    });
    void this.#read();
    await this.#send({ op: "subscribe", from: 1 });
    this.#sessionId = await hello;
    const initialized = await this.#ask(INITIALIZE, "initialize", {
      protocolVersion: 2,
      clientInfo: { name: "adroit-next", version: "0.0.0" },
      capabilities: {},
    });
    return this.#connection(initialized as Initialized);
  }

  #hello: (session: string) => void = () => {};
  #failed: (error: Error) => void = () => {};

  #connection(initialized: Initialized): SessionChat {
    const capabilities = initialized.capabilities?.session;
    const extensions = initialized._meta?.acpAdapter !== undefined;
    return {
      sessionId: this.#sessionId,
      abilities: { steer: extensions },
      promptCapabilities: { image: capabilities?.prompt?.image != null },
      ...(capabilities?.title != null
        ? {
            setTitle: async (title: string) => {
              await this.#request("session/set_title", { sessionId: this.#sessionId, title });
            },
          }
        : {}),
      prompt: ({ prompt, idempotencyKey, steer }) =>
        this.#request("session/prompt", {
          sessionId: this.#sessionId,
          prompt: prompt satisfies ContentBlock[],
          idempotencyKey,
          ...(steer ? { _meta: { acpAdapter: { steer: true } } } : {}),
        }) as Promise<PromptResponse>,
      cancel: () =>
        this.#send({
          op: "acp",
          acp: { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: this.#sessionId } },
        }),
      connect: (client) => this.#connect(client),
      close: () => this.#close(),
    };
  }

  #connect(client: ChatClient): () => void {
    this.#client = client;
    this.#asked.clear();
    for (const message of this.#log) {
      if (message.method === "session/update") this.#update(message);
    }
    if (this.#caughtUp) this.#askOpen();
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
        this.#hello(reply.session);
        return;
      case "entry":
        this.#entry(reply.acp);
        return;
      case "caught_up":
        this.#caughtUp = true;
        this.#askOpen();
        return;
      case "acp":
        if (reply.acp.id !== undefined) {
          this.#waiting.get(reply.acp.id)?.(reply.acp);
          this.#waiting.delete(reply.acp.id);
        }
        return;
      default:
        return;
    }
  }

  #entry(message: Message): void {
    this.#log.push(message);
    if (message.method === "session/update") {
      this.#update(message);
    } else if (message.method !== undefined && QUESTIONS.has(message.method)) {
      if (message.id === undefined) return;
      this.#open.set(message.id, message);
      if (this.#caughtUp) this.#askOpen();
    } else if (message.method === undefined && message.id !== undefined) {
      // An answer to one of the agent's questions, from whichever client.
      this.#open.delete(message.id);
      this.#asked.delete(message.id);
    }
  }

  #update(message: Message): void {
    this.#client?.sessionUpdate(message.params as UpdateSessionNotification);
  }

  /** Puts each open question to the chat that has not been asked it. */
  #askOpen(): void {
    const client = this.#client;
    if (!client) return;
    for (const [id, question] of this.#open) {
      if (this.#asked.has(id)) continue;
      this.#asked.add(id);
      // The chat may answer after someone else did, and the agent may have
      // asked again under the same id since: only this question is answered.
      const answer = (result: unknown) => {
        if (this.#open.get(id) !== question) return;
        void this.#send({ op: "acp", acp: { jsonrpc: "2.0", id, result } });
      };
      if (question.method === "session/request_permission") {
        client
          .requestPermission(question.params as RequestPermissionRequest)
          .then(answer, () => answer({ outcome: { outcome: "cancelled" } }));
      } else {
        client
          .createElicitation(question.params as CreateElicitationRequest)
          .then(answer, () => answer({ action: "cancel" }));
      }
    }
  }

  #close(): void {
    this.#client = null;
    this.#closed = true;
    this.#end(null);
  }

  #end(error: string | null): void {
    if (this.#ended !== undefined) return;
    this.#ended = error;
    this.#failed(new Error(error ?? "the session ended"));
    for (const [, resolve] of this.#waiting) {
      resolve({
        jsonrpc: "2.0",
        error: { code: -32603, message: error ?? "the session ended" },
      });
    }
    this.#waiting.clear();
    this.#client?.closed?.(error);
    this.#stream.close();
  }

  #request(method: string, params: unknown): Promise<unknown> {
    this.#next += 1;
    return this.#ask(this.#next, method, params);
  }

  async #ask(id: string | number, method: string, params: unknown): Promise<unknown> {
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

/** What `initialize` answers, as far as the chat reads it. */
interface Initialized {
  capabilities?: { session?: { prompt?: { image?: unknown }; title?: unknown } };
  _meta?: { acpAdapter?: unknown };
}
