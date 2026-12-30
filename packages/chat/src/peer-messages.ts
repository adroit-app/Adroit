// Which entries of a conversation are messages between sessions, told to the
// chat in `_meta.adroitChat.message`, so it need not draw them as the user's
// prompts or as any other tool call.
//
// A received one is known by the heading Adroit gives it for the agent
// (crates/session-host/src/hub.rs), and not by a mark the host logs, as
// conversations logged before have only the heading.

import type { Peer, PeerMessage, UpdateSessionNotification } from "@adroit-app/chat-core";

/** The session an id or a short code names, when it is known. */
export type NamedPeer = (named: string) => Peer | undefined;

const STRING = String.raw`"(?:[^"\\]|\\.)*"`;
const MARKS = [
  "Adroit peer message.",
  "[parent] Adroit message.",
  "[child] Adroit notice.",
  "[adroit] Adroit notice.",
  "[user] Adroit reviewed words.",
] as const;
const HEADING = new RegExp(
  `^(${MARKS.map((mark) => mark.replace(/[[\].]/g, "\\$&")).join("|")}) ` +
    String.raw`(?:([^\n]*?) )??Sender: \{"session":${STRING}\}\. Message: ${STRING}\. ` +
    String.raw`Context: (\{"code":${STRING},"session":${STRING},"name":(?:${STRING}|null),"cwd":${STRING}\})\.` +
    String.raw`(?: Proposal: ${STRING}\. Approved at: \d+\.)? This [^\n]*\.\n\n`,
);

/** The message `text` of a prompt is, when it is headed in exactly Adroit's form. */
export function receivedMessage(text: string): PeerMessage | undefined {
  const heading = HEADING.exec(text);
  if (!heading) return undefined;
  const [whole, mark, handling = "", context = ""] = heading;
  const sender = record(parsed(context));
  if (!sender) return undefined;
  const peer = {
    id: String(sender.session),
    code: String(sender.code),
    name: typeof sender.name === "string" ? sender.name : null,
  };
  const body = text.slice(whole.length);
  const message = { direction: "in", peer, text: body } as const;
  switch (mark) {
    case "[parent] Adroit message.":
      return { ...message, label: "Parent" };
    case "[child] Adroit notice.":
      return { ...message, ...notice(body, peer.code) };
    case "[adroit] Adroit notice.":
      return { ...message, ...become(body) };
    case "[user] Adroit reviewed words.":
      return { ...message, words: true };
  }
  if (handling.startsWith("Work request.")) return { ...message, label: "Request" };
  if (handling.startsWith("Information only.")) {
    return { ...message, label: "Request, not accepted" };
  }
  return message;
}

/** How a child stands, by how `body` of crates/server/src/family.rs begins to say it. */
const STANDS: ReadonlyArray<[begins: string, label: string, state?: PeerMessage["state"]]> = [
  ["waits for an answer.", "Asks", "asks"],
  ["ended its turn and waits for an answer.", "Asks", "asks"],
  ["ended its turn with an error.", "Failed", "failed"],
  ["ended its turn with nothing left open.", "Finished"],
  ["ended its turn with its plan unfinished", "Stopped early"],
  ["was interrupted", "Interrupted", "failed"],
  ["was closed.", "Closed"],
];
/**
 * What became of what a session asked for, by how `body` of
 * crates/server/src/moves.rs or crates/server/src/relays.rs says it.
 */
function become(body: string): Partial<PeerMessage> {
  if (body.startsWith("You asked to move, and work in ")) return { label: "Moved" };
  if (body.startsWith("You asked to move to ")) return { label: "Not moved", state: "failed" };
  if (body.startsWith("The user passed on the words you proposed ")) {
    return { label: "Words passed on" };
  }
  if (body.startsWith("The user declined to pass on the words you proposed ")) {
    return { label: "Words not passed on", state: "failed" };
  }
  return {};
}

const QUIET = /^works, but nothing was heard of it for (\d+) minutes\./;
const ASKS = "It asks:\n\n";
const PLAN = "\n\nIts plan:\n\n";
const ANSWER = "\n\nIts last answer:\n\n";

function notice(body: string, code: string): Partial<PeerMessage> {
  const named = ` (#${code}) `;
  const at = body.indexOf(named);
  if (at < 0) return {};
  const stands = body.slice(at + named.length);
  const minutes = QUIET.exec(stands)?.[1];
  if (minutes) return { label: `Quiet for ${minutes} min`, state: "quiet" };
  const known = STANDS.find(([begins]) => stands.startsWith(begins));
  if (!known) return {};
  const [, label, state] = known;
  const text = asked(stands) ?? answered(stands);
  return { label, ...(state ? { state } : {}), ...(text ? { text } : {}) };
}

/** What a child said last, and then how its plan stands: a row shows the first line alone. */
function answered(stands: string): string | undefined {
  const answer = after(stands, ANSWER);
  if (answer === undefined) return undefined;
  const plan = after(stands.slice(0, stands.indexOf(ANSWER)), PLAN);
  return plan === undefined ? answer : `${answer}${PLAN}${plan}`;
}

/** What a child's agent asks, in words rather than as the requests it is told by. */
function asked(stands: string): string | undefined {
  if (!stands.startsWith("waits for an answer.")) return undefined;
  const requests = after(stands, ASKS);
  if (!requests) return undefined;
  // One cut short does not read as a request: all of it is told as it came.
  const words = requests.split("\n\n").map((request) => question(record(parsed(request))));
  return words.every((one) => one !== undefined) ? words.join("\n\n") : requests;
}

function question(request: Fields | undefined): string | undefined {
  const fields = Object.values(record(record(request?.requestedSchema)?.properties) ?? {});
  const several = fields.flatMap((field) => {
    const said = record(field)?.description ?? record(field)?.title;
    return typeof said === "string" ? [`- ${said}`] : [];
  });
  const said = request?.message ?? request?.title;
  if (typeof said !== "string") return undefined;
  return several.length > 1 ? `${said}\n${several.join("\n")}` : said;
}

function after(text: string, mark: string): string | undefined {
  const at = text.indexOf(mark);
  return at < 0 ? undefined : text.slice(at + mark.length);
}

/** A session's short code, as crates/sessions/src/codes.rs makes it. */
const CODE = /^[2-9a-hjkmnp-z]{4}$/;

/** What was told of a tool call that may have sent a message. */
interface Call {
  tool?: string;
  input?: Fields;
  output?: unknown;
  failed?: boolean;
}

/** The message `call` of one of Adroit's tools sent, when it is known to whom. */
export function sentMessage(call: Call, find: NamedPeer): PeerMessage | undefined {
  const { input } = call;
  if (!input) return undefined;
  const named = (value: unknown): Peer | undefined => {
    if (typeof value !== "string") return undefined;
    const name = value.replace(/^#/, "");
    // A session no longer listed is still known by its code.
    return find(name) ?? (CODE.test(name) ? { id: name, code: name, name: null } : undefined);
  };
  const words = (value: unknown) => (typeof value === "string" ? value : "");
  const result = () => record(parsed(textIn(call.output)));
  const message = (
    peer: Peer | undefined,
    said: { text: string; label?: string; words?: true },
  ): PeerMessage | undefined =>
    peer && { direction: "out", peer, ...said, ...(call.failed ? { state: "failed" } : {}) };
  switch (call.tool) {
    case "send":
      return message(named(input.to), { text: words(input.body) });
    case "request":
      return message(named(input.to), { text: words(input.body), label: "Request" });
    case "start_session":
      return message(peerIn(result()), { text: words(input.prompt), label: "Started" });
    case "continue_session":
      return message(peerIn(result()) ?? named(input.id), { text: "", label: "Continued" });
    case "answer_child":
      return message(named(input.id), { text: answer(input), label: "Answered" });
    case "propose_relay": {
      // Words that wait for the user's review were not sent yet.
      const { to, sent } = result() ?? {};
      if (!Array.isArray(to) || to.length !== 1) return undefined;
      if (!Array.isArray(sent) || sent.length !== 1) return undefined;
      return message(peerIn(record(to[0])), { text: words(input.body), words: true });
    }
    default:
      return undefined;
  }
}

function answer(input: Fields): string {
  if (typeof input.option === "string") return input.option;
  const content = record(input.content);
  if (!content) return "Declined";
  return Object.values(content)
    .map((value) => (Array.isArray(value) ? value.join(", ") : String(value)))
    .join("\n");
}

function peerIn(party: Fields | undefined): Peer | undefined {
  const id = party?.session ?? party?.id;
  if (typeof id !== "string" || typeof party?.code !== "string") return undefined;
  return { id, code: party.code, name: typeof party.name === "string" ? party.name : null };
}

interface Said {
  text: string;
  ended: boolean;
}

/** `notification` with `message` in its `_meta`, or as it is without one. */
function told(
  notification: UpdateSessionNotification,
  message: PeerMessage | undefined,
): UpdateSessionNotification {
  if (!message) return notification;
  const update = notification.update as unknown as Fields;
  const meta = record(update._meta);
  return {
    ...notification,
    update: {
      ...update,
      _meta: { ...meta, adroitChat: { ...record(meta?.adroitChat), message } },
    },
  } as unknown as UpdateSessionNotification;
}

/** Tells which updates of a conversation are messages between sessions. */
export class PeerMessages {
  readonly #find: NamedPeer;
  /** What was told of each tool call; null for one that is not Adroit's. */
  readonly #calls = new Map<string, Call | null>();
  /** What the chunks of a user's message said so far. */
  #chunks = new Map<string, Said>();

  constructor(find: NamedPeer = () => undefined) {
    this.#find = find;
  }

  /**
   * `notification` with the message it is of in its `_meta`, or as it is. A
   * later part of a tool call may be marked before an earlier one, as history
   * is read back: the one that completes what is known of it is marked.
   */
  mark(notification: UpdateSessionNotification): UpdateSessionNotification {
    return told(notification, this.#message(notification.update as unknown as Fields));
  }

  /**
   * `run`, logged before everything marked so far, marked as `mark` does. A
   * message whose chunks go on after it is marked with all they say.
   */
  markEarlier(run: readonly UpdateSessionNotification[]): UpdateSessionNotification[] {
    const later = this.#chunks;
    this.#chunks = new Map();
    const marked = run.map((one) => this.mark(one));
    for (const [id, rest] of later) {
      const begun = this.#chunks.get(id);
      if (!begun || begun.ended) {
        this.#chunks.set(id, rest);
        continue;
      }
      const whole = { text: begun.text + rest.text, ended: rest.ended };
      this.#chunks.set(id, whole);
      const at = marked.findLastIndex(({ update }) => {
        const { sessionUpdate, messageId } = update as unknown as Fields;
        return sessionUpdate === "user_message_chunk" && String(messageId) === id;
      });
      const last = marked[at];
      if (last) marked[at] = told(last, receivedMessage(whole.text));
    }
    return marked;
  }

  #message(update: Fields): PeerMessage | undefined {
    switch (update.sessionUpdate) {
      case "user_message_chunk": {
        const id = String(update.messageId);
        const had = this.#chunks.get(id);
        const text = (had && !had.ended ? had.text : "") + textIn(update.content);
        this.#chunks.set(id, { text, ended: false });
        // Its end may be on a page of history already told, so each chunk tells it.
        return receivedMessage(text);
      }
      case "user_message": {
        // A replayed one comes in chunks, and then as a message without content.
        const said = this.#chunks.get(String(update.messageId));
        if (said) said.ended = true;
        return receivedMessage(
          update.content === undefined ? (said?.text ?? "") : textIn(update.content),
        );
      }
      case "tool_call":
      case "tool_call_update":
        return this.#sent(update);
      default:
        return undefined;
    }
  }

  #sent(update: Fields): PeerMessage | undefined {
    const id = String(update.toolCallId);
    const call = this.#calls.get(id) ?? {};
    if (this.#calls.get(id) === null) return undefined;
    call.tool ??= toolIn(update);
    if (call.tool === undefined && typeof update.title === "string") {
      this.#calls.set(id, null);
      return undefined;
    }
    const input = record(update.rawInput);
    if (input && Object.keys(input).length > 0) call.input = input;
    if (update.rawOutput != null) call.output = update.rawOutput;
    if (update.status === "failed") call.failed = true;
    this.#calls.set(id, call);
    return sentMessage(call, this.#find);
  }
}

/**
 * The tool of Adroit's MCP server a call is of. Claude Code and Pi name it
 * `mcp__adroit__send`, Codex titles it `adroit.send`, and others join the two
 * names with underscores.
 */
function toolIn({ name, title }: Fields): string | undefined {
  for (const named of [name, title]) {
    const tool = /^(?:mcp__adroit__|adroit(?:\.|__?))([a-z_]+)$/.exec(String(named))?.[1];
    if (tool) return tool;
  }
  return undefined;
}

type Fields = Record<string, unknown>;

function record(value: unknown): Fields | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
}

function parsed(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** The text of ACP or MCP content: a string, a block, blocks, or a result that holds them. */
function textIn(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(textIn).join("");
  const block = record(content);
  if (typeof block?.text === "string") return block.text;
  return block?.content === undefined ? "" : textIn(block.content);
}
