// What one machine serves to itself, asked for over its link for the frames
// that show it.

import type { Link, Stream } from "@adroit/link";
import { isLocal } from "../page-address.ts";
import type { Asked, Headers, Reach, Starting, Told } from "./channel.ts";
import { Cookies } from "./cookies.ts";
import { goingOn, missing, passedOn, reachingPorts, started } from "./documents.ts";
import { isShown, schemeUrl } from "./origins.ts";
import { allows, askedFirst, shares, unusualHeaders } from "./sharing.ts";

interface SiteRequest {
  port: number;
  method: string;
  target: string;
  headers: Headers;
  body?: boolean;
  socket?: boolean;
}
interface SiteReply {
  status: number;
  headers: Headers;
}

/** An answer, whose body comes as the site sends it. */
export interface SiteAnswer extends SiteReply {
  body: AsyncIterable<Uint8Array<ArrayBuffer>>;
}

export interface Wanted {
  method: string;
  /** The address the machine knows. */
  url: string;
  headers: Headers;
  body?: ArrayBuffer;
  reach: Reach;
  credentials?: boolean;
  referrer?: string;
  /** The address of the document that asks, as the machine knows it. */
  from: string;
  /** What the machine's ports are named after here, where each has an origin of its own. */
  machine?: string;
}

/** What the answer to a request for a document makes of the frame. */
export type Landing =
  /** A document with Adroit's script, which tells of itself. */
  | "told"
  /** One that can tell nothing, as a picture. */
  | "untold"
  /** None: the document before stays. */
  | "stays"
  /** None still, and what came instead is whole. */
  | "saved";

const isHtml = (headers: Headers) =>
  /^(text\/html|application\/xhtml\+xml)\b/i.test(headerOf(headers, "content-type") ?? "");

export function landingOf({ status, headers }: SiteReply): Landing {
  const saved = /^\s*attachment\b/i.test(headerOf(headers, "content-disposition") ?? "");
  if (saved || status === 204 || status === 205) return "stays";
  return isHtml(headers) ? "told" : "untold";
}

/** The document that asks over a port, which may say anything of itself. */
export interface Asker {
  /** The address the machine knows `url` by. */
  known(url: string): string;
  /** The document's address, as the machine knows it. */
  from: string;
  /** Whether only its scripts ask over the port. */
  scripts: boolean;
  /** Told what is not a request. */
  hears(asked: Asked): void;
  /** Told of the answer to a document it goes on to at `url`. */
  lands(url: string, landing: Landing): void;
}

type Opening = Pick<Link, "open">;

/** A link holds only so many streams, and the window needs some for itself. */
const AT_ONCE = 16;
/** How many connections stay open beside those: each holds a stream until its page is left. */
const LASTING = 24;
const MOST_REDIRECTS = 20;
/** How many pages in a row, those of every tab together, may lead on before one is there to show. */
const MOST_LED = 100;
const PIECE = 256 * 1024;
/** What the machine's request says itself, or says of an origin that is not the site's. */
const REPLACED =
  /^(host|connection|content-length|cookie|origin|referer|accept-encoding|upgrade-insecure-requests|sec-fetch-.*)$/;

const portOf = (url: URL) => Number(url.port || 80);
const headerOf = (headers: Headers, name: string) => headers.find(([one]) => one === name)?.[1];
/** What an element shows of another port without its leave, and a script then may not read as text. */
const SHOWN =
  /^(image|audio|video|font)\/|^(text\/css|(text|application)\/(x-)?(java|ecma)script|application\/(wasm|font-.*))\b/i;
/** How much another port's answer to `asked` may be seen: an element asks plainly, or is none. */
const reachOf = ({ method, headers, reach }: Extract<Asked, { kind: "request" }>): Reach =>
  reach === "element" && /^(GET|HEAD)$/.test(method) && unusualHeaders(headers).length === 0
    ? "element"
    : "script";
/** Gives a copy whose bytes can be handed to another thread. */
const owned = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(bytes);

export class Site {
  readonly #link: () => Opening | undefined;
  readonly #cookies = new Cookies();
  readonly #watching = new Set<() => void>();
  #free = AT_ONCE;
  #lasting = 0;
  readonly #queue: (() => void)[] = [];
  #led = 0;

  constructor(link: () => Opening | undefined) {
    this.#link = link;
  }

  /** Answers what the document of `asker` asks on `port`. */
  serve(port: MessagePort, { known, from, scripts, hears, lands }: Asker): () => void {
    const tell = (told: Told) =>
      port.postMessage(told, told.kind === "data" ? [told.bytes.buffer] : []);
    const open = new Map<number, { stop(): void; hear?(asked: Asked): void }>();
    let seen = this.#cookies.seen(from);
    const watch = () => {
      const value = this.#cookies.seen(from);
      if (value === seen) return;
      seen = value;
      tell({ kind: "cookies", value });
    };
    this.#watching.add(watch);
    const close = () => {
      this.#watching.delete(watch);
      tell({ kind: "over" });
      port.onmessage = null;
      port.close();
      for (const one of open.values()) one.stop();
    };
    const own = (url: string) => URL.canParse(url) && new URL(url).origin === new URL(from).origin;
    port.onmessage = ({ data: asked }: MessageEvent<Asked>) => {
      if ((asked.kind === "request" || asked.kind === "socket") && open.has(asked.id)) return;
      if (asked.kind === "request") {
        const ended = new AbortController();
        open.set(asked.id, { stop: () => ended.abort() });
        // Named one by one: a page may put in what only the window tells.
        const { id, method, headers, body, credentials, referrer } = asked;
        const url = known(asked.url);
        const wanted: Wanted = {
          method,
          headers,
          url,
          ...(body ? { body } : {}),
          credentials: credentials === true,
          // The document says itself how it reads the answer, and could say what gives it more.
          reach: own(url) ? asked.reach : scripts ? "script" : reachOf(asked),
          from,
          ...(referrer === undefined ? {} : { referrer: known(referrer) }),
        };
        let landing: Landing | undefined;
        void this.#request(wanted, ended.signal, (told) => {
          if (told.kind === "head" && wanted.reach === "page") {
            landing = landingOf(told);
            lands(url, landing);
          }
          tell({ ...told, id });
        }).finally(() => {
          open.delete(id);
          if (landing === "stays") lands(url, "saved");
        });
      } else if (asked.kind === "stop") open.get(asked.id)?.stop();
      else if (asked.kind === "socket") {
        const { id, protocols } = asked;
        const socket = this.#socket(known(asked.url), protocols, from, (told) => {
          tell({ ...told, id });
          if (told.kind === "closed") open.delete(id);
        });
        open.set(id, socket);
      } else if (asked.kind === "say" || asked.kind === "close") open.get(asked.id)?.hear?.(asked);
      else if (asked.kind === "cookie") {
        this.#cookies.set(asked.set, from, true);
        seen = this.#cookies.seen(from);
        tell({ kind: "kept", value: seen });
        this.#told();
      } else if (asked.kind === "at") {
        const url = known(asked.url);
        if (own(url) && isShown(url)) hears({ ...asked, url });
      } else if (asked.kind === "leads") hears({ ...asked, url: known(asked.url) });
      else if (asked.kind !== "titled" || typeof asked.title === "string") {
        if (asked.kind === "gone") close();
        hears(asked);
      }
    };
    return close;
  }

  #told(): void {
    for (const watch of this.#watching) watch();
  }

  async #request(
    wanted: Wanted,
    signal: AbortSignal,
    tell: (told: Anonymous<Told>) => void,
  ): Promise<void> {
    try {
      const { status, headers, body } = await this.ask(wanted, signal);
      tell({ kind: "head", status, headers });
      for await (const bytes of body) tell({ kind: "data", bytes });
      tell({ kind: "end" });
    } catch (error) {
      if (!signal.aborted) tell({ kind: "failed", reason: reasonOf(error) });
    }
  }

  /** Asks for what `wanted` is; a page that cannot be had is answered with one that tells why. */
  async ask(wanted: Wanted, signal?: AbortSignal): Promise<SiteAnswer> {
    try {
      return await this.#followed(wanted, signal);
    } catch (error) {
      if (wanted.reach !== "page" || signal?.aborted) throw error;
      this.#led = 0;
      const starting = { ...this.#starting(wanted, wanted.url), missed: reasonOf(error) };
      return { ...page(missing(starting)), status: 502 };
    }
  }

  /** Asks for what `wanted` is, following where it leads as a browser would. */
  async #followed(wanted: Wanted, signal?: AbortSignal): Promise<SiteAnswer> {
    const { url: first, method: how, headers: told, body: held, ...rest } = wanted;
    let [url, method, headers, body] = [first, how, told, held];
    for (let led = 0; led <= MOST_REDIRECTS; led++) {
      if (!isLocal(url)) throw new Error(`it leads to ${url}, which this tab does not show`);
      const answer = await this.#shared(
        { ...rest, url, method, headers, ...(body ? { body } : {}) },
        signal,
      );
      const location = headerOf(answer.headers, "location");
      if (location === undefined || ![301, 302, 303, 307, 308].includes(answer.status))
        return this.#drawn(wanted, url, answer);
      const next = new URL(location, url).href;
      const posts = answer.status === 307 || answer.status === 308;
      if (wanted.reach === "page" && (method === "GET" || !posts)) {
        await answer.drop();
        if (++this.#led > MOST_LED) throw new Error("it leads on and on");
        return page(goingOn(framed(next, url, wanted.machine), this.#starting(wanted, url)));
      }
      await answer.drop();
      if (!posts && method !== "GET" && method !== "HEAD") {
        method = "GET";
        body = undefined;
        headers = headers.filter(([name]) => !/^content-/i.test(name));
      }
      url = next;
    }
    throw new Error("it leads on and on");
  }

  /** Asks as a page may: what another port does not share is not given to its scripts. */
  async #shared(wanted: Wanted, signal?: AbortSignal): Promise<Raw> {
    const origin = new URL(wanted.from).origin;
    const { method, credentials = false, reach } = wanted;
    // Where each port has an origin of its own, the browser sees to it itself.
    if (wanted.machine !== undefined || reach === "page" || new URL(wanted.url).origin === origin)
      return this.#send(wanted, signal);
    if (reach === "element") {
      const answer = await this.#send(wanted, signal);
      const leads = headerOf(answer.headers, "location") !== undefined;
      if (leads || SHOWN.test(headerOf(answer.headers, "content-type") ?? "")) return answer;
      await answer.drop();
      throw new Error(`${new URL(wanted.url).origin} gave what no element of ${origin} shows`);
    }
    const unusual = unusualHeaders(wanted.headers);
    if (askedFirst(method, wanted.headers)) {
      const first = await this.#send(
        {
          url: wanted.url,
          from: wanted.from,
          reach,
          method: "OPTIONS",
          headers: [
            ["access-control-request-method", method],
            ...(unusual.length > 0
              ? [["access-control-request-headers", unusual.join(",")] as [string, string]]
              : []),
          ],
        },
        signal,
      );
      await first.drop();
      if (
        first.status < 200 ||
        first.status > 299 ||
        !shares(first.headers, origin, credentials) ||
        !allows(first.headers, method, unusual)
      )
        throw new Error(`${new URL(wanted.url).origin} does not allow ${origin} this request`);
    }
    const answer = await this.#send(wanted, signal);
    if (!shares(answer.headers, origin, credentials)) {
      await answer.drop();
      throw new Error(`${new URL(wanted.url).origin} does not share its answer with ${origin}`);
    }
    return answer;
  }

  async #send(wanted: Wanted, signal?: AbortSignal): Promise<Raw> {
    const { method, body } = wanted;
    const at = new URL(wanted.url);
    if (at.protocol !== "http:") throw new Error("a page served over https is not shown here");
    const own = at.origin === new URL(wanted.from).origin;
    const cookie =
      own || wanted.credentials || wanted.reach !== "script" ? this.#cookies.sent(wanted.url) : "";
    const headers: Headers = [
      ["host", at.host],
      ...wanted.headers.filter(([name]) => !REPLACED.test(name.toLowerCase())),
      ["accept-encoding", "identity"],
      ...(cookie ? [["cookie", cookie] as [string, string]] : []),
      ...(!own || !/^(GET|HEAD)$/.test(method)
        ? [["origin", new URL(wanted.from).origin] as [string, string]]
        : []),
      ...(wanted.referrer && isLocal(wanted.referrer)
        ? [["referer", wanted.referrer.replace(/#.*/, "")] as [string, string]]
        : []),
      ...(body || !/^(GET|HEAD|OPTIONS)$/.test(method)
        ? [["content-length", String(body?.byteLength ?? 0)] as [string, string]]
        : []),
    ];
    const lasts = headerOf(wanted.headers, "accept") === "text/event-stream";
    const leave = lasts ? this.#stays() : await this.#turn(signal);
    let stream: Stream | undefined;
    const drop = async () => {
      stream?.close();
      leave();
    };
    const given = () => void drop();
    signal?.addEventListener("abort", given, { once: true });
    try {
      stream = this.#opened();
      const request: SiteRequest = {
        port: portOf(at),
        method,
        target: at.pathname + at.search,
        headers,
        ...(body ? { body: true } : {}),
      };
      await stream.sendJson(request);
      if (body) {
        for (let from = 0; from < body.byteLength; from += PIECE)
          await stream.send(new Uint8Array(body.slice(from, from + PIECE)));
        await stream.send(new Uint8Array());
      }
      const reply = await stream.recvJson<SiteReply>();
      if (!reply) throw new Error("the machine gave no answer");
      for (const [name, value] of reply.headers)
        if (name === "set-cookie") this.#cookies.set(value, wanted.url);
      if (reply.headers.some(([name]) => name === "set-cookie")) this.#told();
      const answering = stream;
      const pieces = async function* () {
        try {
          for (let piece = await answering.recv(); piece; piece = await answering.recv())
            yield owned(piece);
          answering.finish();
        } finally {
          signal?.removeEventListener("abort", given);
          await drop();
        }
      };
      return { ...reply, body: pieces(), drop };
    } catch (error) {
      signal?.removeEventListener("abort", given);
      await drop();
      throw new Error(reasonOf(error));
    }
  }

  async #drawn(wanted: Wanted, url: string, answer: Raw): Promise<SiteAnswer> {
    const { status } = answer;
    if (wanted.reach === "page") this.#led = 0;
    const body = decoded(answer);
    const headers = passedOn(answer.headers).map(([name, value]): [string, string] =>
      // The page that asked is at an origin of the frame's here, not the site's.
      name === "access-control-allow-origin" && wanted.machine !== undefined && value !== "*"
        ? [name, originOf(value, wanted.machine)]
        : [name, value],
    );
    const type = headerOf(headers, "content-type") ?? "";
    if (wanted.reach !== "page" || landingOf(answer) !== "told") return { status, headers, body };
    const others = headers.filter(([name]) => name !== "content-type");
    return {
      status,
      headers: [...others, ["content-type", "text/html; charset=utf-8"]],
      body: html(body, type, this.#starting(wanted, url)),
    };
  }

  #starting({ machine }: Wanted, url: string): Starting {
    return { cookies: this.#cookies.seen(url), ...(machine === undefined ? {} : { machine }) };
  }

  #opened(): Stream {
    const link = this.#link();
    if (!link) throw new Error("its machine is not linked");
    return link.open("site");
  }

  /** Takes one of the streams that stay open, and gives what lets go of it. */
  #stays(): () => void {
    if (this.#lasting >= LASTING) throw new Error("too many connections are open");
    this.#lasting++;
    let held = true;
    return () => {
      if (held) this.#lasting--;
      held = false;
    };
  }

  /** Waits for one of the streams requests take, and gives what lets go of it. */
  async #turn(signal?: AbortSignal): Promise<() => void> {
    if (this.#free > 0) this.#free--;
    else await new Promise<void>((resolve) => this.#queue.push(resolve));
    let held = true;
    const leave = () => {
      if (!held) return;
      held = false;
      const next = this.#queue.shift();
      if (next) next();
      else this.#free++;
    };
    if (signal?.aborted) {
      leave();
      throw signal.reason;
    }
    return leave;
  }

  #socket(
    url: string,
    protocols: string[],
    from: string,
    tell: (told: Anonymous<Told>) => void,
  ): { stop(): void; hear(asked: Asked): void } {
    const at = new URL(url.replace(/^ws/, "http"));
    let stream: Stream | undefined;
    let sent: Promise<void> = Promise.resolve();
    let over = false;
    let leave = () => {};
    const closed = (code: number, reason: string, clean: boolean) => {
      if (over) return;
      over = true;
      tell({ kind: "closed", code, reason, clean });
      stream?.close();
      leave();
    };
    const run = async () => {
      if (!isLocal(at.href) || at.protocol !== "http:") throw new Error("it is no port's here");
      leave = this.#stays();
      stream = this.#opened();
      const cookie = this.#cookies.sent(at.href);
      const request: SiteRequest = {
        port: portOf(at),
        method: "GET",
        target: at.pathname + at.search,
        headers: [
          ["host", at.host],
          ["origin", new URL(from).origin],
          ...(cookie ? [["cookie", cookie] as [string, string]] : []),
          ...(protocols.length > 0
            ? [["sec-websocket-protocol", protocols.join(", ")] as [string, string]]
            : []),
        ],
        socket: true,
      };
      await stream.sendJson(request);
      const reply = await stream.recvJson<SiteReply>();
      if (!reply) throw new Error("the machine gave no answer");
      tell({ kind: "open", protocol: headerOf(reply.headers, "sec-websocket-protocol") ?? "" });
      for (let message = await stream.recv(); message; message = await stream.recv()) {
        const held = owned(message.subarray(1));
        if (message[0] === 0) tell({ kind: "said", data: new TextDecoder().decode(held) });
        else if (message[0] === 1) tell({ kind: "said", data: held.buffer });
        else {
          const code = new DataView(held.buffer).getUint16(0);
          closed(code, new TextDecoder().decode(held.subarray(2)), true);
          return;
        }
      }
      closed(1006, "", false);
    };
    run().catch((error: unknown) => {
      console.debug("A page's connection ended", reasonOf(error));
      closed(1006, "", false);
    });
    const say = (kind: number, bytes: Uint8Array) => {
      const message = new Uint8Array(bytes.length + 1);
      message[0] = kind;
      message.set(bytes, 1);
      sent = sent.then(() => stream?.send(message)).catch(() => {});
    };
    return {
      stop: () => {
        over = true;
        stream?.close();
        leave();
      },
      hear(asked) {
        if (asked.kind === "say")
          typeof asked.data === "string"
            ? say(0, new TextEncoder().encode(asked.data))
            : say(1, new Uint8Array(asked.data));
        else if (asked.kind === "close") {
          const reason = new TextEncoder().encode(asked.reason);
          say(2, new Uint8Array([asked.code >> 8, asked.code & 255, ...reason]));
        }
      },
    };
  }
}

/** What is told of one thing asked, before it is given its number. */
type Anonymous<One> = One extends { id: number } ? Omit<One, "id"> : never;

interface Raw extends SiteAnswer {
  /** Lets go of an answer nobody reads on. */
  drop(): Promise<void>;
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The origin a page of the machine has here, for the one it has there. */
const originOf = (origin: string, machine: string) =>
  URL.canParse(origin) ? schemeUrl(origin, machine).replace(/\/$/, "") : origin;

/** Where a page at `url` is led to by `next`: as a path when it stays at its own port. */
function framed(next: string, url: string, machine: string | undefined): string {
  const at = new URL(next);
  // A path that begins with two slashes would name a host.
  if (at.origin === new URL(url).origin)
    return at.pathname.replace(/^\/\//, "/.//") + at.search + at.hash;
  return machine === undefined ? next : schemeUrl(next, machine);
}

function page(text: string): SiteAnswer {
  return {
    status: 200,
    headers: [["content-type", "text/html; charset=utf-8"]],
    body: (async function* () {
      yield owned(new TextEncoder().encode(text));
    })(),
  };
}

/** The body as it was before the site packed it, which it may though it is asked not to. */
function decoded({ headers, body, drop }: Raw): SiteAnswer["body"] {
  const packed = headerOf(headers, "content-encoding")?.toLowerCase();
  if (packed !== "gzip" && packed !== "deflate") return body;
  return piped(body, new DecompressionStream(packed), drop);
}

async function* piped<Out>(
  body: SiteAnswer["body"],
  through: ReadableWritablePair<Out, Uint8Array<ArrayBuffer>>,
  drop: () => Promise<void>,
): AsyncGenerator<Out> {
  const pieces = body[Symbol.asyncIterator]();
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      const { done, value } = await pieces.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() {
      // The piece it waits for may never come, and its end is waited for until then.
      await drop();
      await pieces.return?.();
    },
  });
  const reader = source.pipeThrough(through).getReader();
  try {
    for (let read = await reader.read(); !read.done; read = await reader.read()) yield read.value;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** How much of a document may say what it is written in. */
const SAYS_CHARSET = 1024;

/** An HTML document with Adroit's script first, in UTF-8 whatever it came in. */
async function* html(
  body: SiteAnswer["body"],
  type: string,
  starting: Starting,
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const { machine } = starting;
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  let held = 0;
  let decoder: TextDecoder | undefined;
  const encoder = new TextEncoder();
  let cut = "";
  /** What came so far, but for a tag cut in two, which is held for its rest. */
  const whole = (text: string, last = false) => {
    const all = cut + text;
    const open = last ? -1 : all.lastIndexOf("<");
    const until = open > all.lastIndexOf(">") ? open : all.length;
    cut = all.slice(until);
    return encoder.encode(reachingPorts(all.slice(0, until), machine));
  };
  const begin = () => {
    const first = joined(pieces);
    decoder = decoderOf(type, first);
    return whole(started(decoder.decode(first, { stream: true }), starting));
  };
  for await (const piece of body) {
    if (decoder) {
      yield whole(decoder.decode(piece, { stream: true }));
      continue;
    }
    pieces.push(piece);
    held += piece.length;
    if (held >= SAYS_CHARSET) yield begin();
  }
  if (!decoder) yield begin();
  yield whole(decoder?.decode() ?? "", true);
}

function joined(pieces: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const whole = new Uint8Array(pieces.reduce((length, piece) => length + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.length;
  }
  return whole;
}

function decoderOf(type: string, start: Uint8Array<ArrayBuffer>): TextDecoder {
  const said = /charset\s*=\s*["']?([^\s"';>]+)/i;
  const told =
    said.exec(type) ?? said.exec(new TextDecoder("latin1").decode(start.subarray(0, SAYS_CHARSET)));
  try {
    return new TextDecoder(told?.[1] ?? "utf-8");
  } catch {
    return new TextDecoder();
  }
}
