// Runs first in each of a site's documents, and stands in for what the frame
// cannot do for it: connections, cookies, and leading out of the frame.

import { type Hello, type Mine, ofAdroit, type Starting, type Told } from "./channel.ts";
import { EventReader } from "./events.ts";
import { isLocal } from "../page-address.ts";
import { isShown, pathUrl, schemeUrl } from "./origins.ts";
import { Channel } from "./requests.ts";
import { type How, stepped } from "./steps.ts";

const { open: plainOpen } = window;
const starting: Starting = JSON.parse(document.currentScript?.dataset.adroit ?? "{}");
document.currentScript?.remove();
const { machine } = starting;

function windowPort(): MessagePort {
  const { port1, port2 } = new MessageChannel();
  const hello: Hello = {
    adroit: "channel",
    path: location.pathname,
    ...(starting.leading ? { leading: true } : {}),
  };
  top?.postMessage(hello, "*", [port2]);
  return port1;
}

/** What waits for a cookie set here to be kept: a request goes to the window another way, and may be first. */
const keeping: (() => void)[] = [];
let kept: Promise<void> | undefined;
let cookies = starting.cookies ?? "";
const channel = new Channel(windowPort(), (told: Told) => {
  if (told.kind === "cookies") cookies = told.value;
  else if (told.kind === "kept") {
    keeping.shift()?.();
    // What is written after it is not in there yet.
    if (keeping.length === 0) cookies = told.value;
  }
});

addEventListener("pagehide", ({ persisted }) => {
  if (!persisted) channel.tell({ kind: "gone" });
});

/** `url` where this frame reaches it: another port of the machine's is elsewhere here. */
const reached = (url: string | URL): string => {
  const { href, origin } = new URL(url, document.baseURI);
  if (origin === location.origin) return href;
  return machine === undefined
    ? new URL(pathUrl(href), location.origin).href
    : schemeUrl(href, machine);
};

/** An event target whose `on…` handlers can be set too, as those of the browser's own. */
class Target extends EventTarget {
  protected handled(...types: string[]): void {
    for (const type of types) {
      let handler: unknown = null;
      this.addEventListener(type, (event) => {
        if (typeof handler === "function") handler.call(this, event);
      });
      Object.defineProperty(this, `on${type}`, {
        configurable: true,
        enumerable: true,
        get: () => handler,
        set: (value: unknown) => {
          handler = typeof value === "function" ? value : null;
        },
      });
    }
  }
}

const SOCKET_STATES = { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 };

class SiteSocket extends Target {
  readonly url: string;
  readyState = 0;
  protocol = "";
  readonly extensions = "";
  readonly bufferedAmount = 0;
  binaryType: "blob" | "arraybuffer" = "blob";
  readonly #id: number;
  #sent: Promise<void> = Promise.resolve();

  constructor(url: string | URL, protocols: string | string[] = []) {
    super();
    this.handled("open", "message", "error", "close");
    const at = new URL(url, document.baseURI);
    if (at.protocol === "http:") at.protocol = "ws:";
    if (at.protocol === "https:") at.protocol = "wss:";
    if (!/^(wss?|adroit-site):$/.test(at.protocol) || at.hash)
      throw new DOMException(`The URL '${url}' is invalid.`, "SyntaxError");
    this.url = at.href;
    this.#id = channel.hear((told) => this.#told(told));
    channel.tell({ kind: "socket", id: this.#id, url: at.href, protocols: [protocols].flat() });
  }

  #told(told: Told): void {
    if (told.kind === "open") {
      this.readyState = 1;
      this.protocol = told.protocol;
      this.dispatchEvent(new Event("open"));
    } else if (told.kind === "said") {
      if (this.readyState !== 1 && this.readyState !== 2) return;
      const data =
        typeof told.data === "string" || this.binaryType === "arraybuffer"
          ? told.data
          : new Blob([told.data]);
      this.dispatchEvent(new MessageEvent("message", { data, origin: new URL(this.url).origin }));
    } else if (told.kind === "closed") {
      channel.forget(this.#id);
      this.readyState = 3;
      const { code, reason, clean: wasClean } = told;
      if (!wasClean) this.dispatchEvent(new Event("error"));
      this.dispatchEvent(new CloseEvent("close", { code, reason, wasClean }));
    }
  }

  send(data: string | Blob | ArrayBuffer | ArrayBufferView<ArrayBuffer>): void {
    if (this.readyState === 0)
      throw new DOMException("Still in CONNECTING state.", "InvalidStateError");
    if (this.readyState !== 1) return;
    const say = (data: string | ArrayBuffer) => channel.tell({ kind: "say", id: this.#id, data });
    const whole =
      data instanceof Blob
        ? data.arrayBuffer()
        : ArrayBuffer.isView(data)
          ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
          : data;
    // A blob is read later, and what is sent after it must not overtake it.
    this.#sent = this.#sent.then(async () => say(await whole));
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    this.#sent = this.#sent.then(() => channel.tell({ kind: "close", id: this.#id, code, reason }));
  }
}
Object.assign(SiteSocket, SOCKET_STATES);
Object.assign(SiteSocket.prototype, SOCKET_STATES);

const EVENT_STATES = { CONNECTING: 0, OPEN: 1, CLOSED: 2 };
const AGAIN_MS = 3_000;

class SiteEvents extends Target {
  readonly url: string;
  readonly withCredentials: boolean;
  readyState = 0;
  readonly #ended = new AbortController();
  readonly #reader = new EventReader();

  constructor(url: string | URL, init: { withCredentials?: boolean } = {}) {
    super();
    this.handled("open", "message", "error");
    this.url = new URL(url, document.baseURI).href;
    this.withCredentials = init.withCredentials ?? false;
    void this.#follow();
  }

  async #follow(): Promise<void> {
    const { signal } = this.#ended;
    while (!signal.aborted) {
      this.#reader.begin();
      let refused = false;
      try {
        const answer = await channel.ask(
          {
            method: "GET",
            url: this.url,
            headers: [
              ["accept", "text/event-stream"],
              ["cache-control", "no-store"],
              ...(this.#reader.id ? [["last-event-id", this.#reader.id] as [string, string]] : []),
            ],
            reach: "script",
            credentials: this.withCredentials,
            referrer: location.href,
          },
          signal,
        );
        const type = answer.headers.find(([name]) => name === "content-type")?.[1] ?? "";
        refused = answer.status !== 200 || !type.startsWith("text/event-stream");
        if (!refused) {
          this.readyState = 1;
          this.dispatchEvent(new Event("open"));
          const reader = answer.body.pipeThrough(new TextDecoderStream()).getReader();
          for (let read = await reader.read(); !read.done; read = await reader.read())
            for (const { type, data, id: lastEventId } of this.#reader.read(read.value)) {
              const origin = new URL(this.url).origin;
              this.dispatchEvent(new MessageEvent(type, { data, lastEventId, origin }));
            }
        }
      } catch {
        // Broken off, it is connected again below.
      }
      if (signal.aborted) return;
      this.readyState = refused ? 2 : 0;
      this.dispatchEvent(new Event("error"));
      if (refused) return;
      await new Promise((resolve) => setTimeout(resolve, this.#reader.retry ?? AGAIN_MS));
    }
  }

  close(): void {
    this.readyState = 2;
    this.#ended.abort();
  }
}
Object.assign(SiteEvents, EVENT_STATES);
Object.assign(SiteEvents.prototype, EVENT_STATES);

Object.assign(window, { WebSocket: SiteSocket, EventSource: SiteEvents });

Object.defineProperty(Document.prototype, "cookie", {
  configurable: true,
  get: () => cookies,
  set: (written: unknown) => {
    const set = String(written);
    const [pair = ""] = set.split(";");
    const name = pair.split("=")[0]?.trim();
    // Seen by the next line already; the window then tells what it made of it.
    const others = cookies.split("; ").filter((one) => one && one.split("=")[0] !== name);
    const until = Date.parse(/;\s*expires\s*=\s*([^;]*)/i.exec(set)?.[1] ?? "");
    const gone = /;\s*max-age\s*=\s*(0|-\d+)\s*(;|$)/i.test(set) || until <= Date.now();
    cookies = [...others, ...(gone ? [] : [pair.trim()])].join("; ");
    const keeps = new Promise<void>((resolve) => keeping.push(resolve)).then(() => {
      if (kept === keeps) kept = undefined;
    });
    kept = keeps;
    channel.tell({ kind: "cookie", set });
  },
});

// The frame's own worker is the only one there can be, and a site that finds
// one it did not make often has it removed.
const workers: ServiceWorkerContainer | undefined = navigator.serviceWorker;
Reflect.deleteProperty(Navigator.prototype, "serviceWorker");
if (workers && machine === undefined) {
  const give = () => {
    const mine: Mine = { adroit: "mine" };
    workers.controller?.postMessage(mine, [windowPort()]);
  };
  workers.addEventListener("message", ({ data }) => {
    if (ofAdroit(data, "wanted")) give();
  });
  workers.startMessages();
  give();
}

{
  const { fetch: plainFetch } = window;
  window.fetch = (input, init) => {
    const url = reached(input instanceof Request ? input.url : input);
    const moved = input instanceof Request && url !== input.url ? new Request(url, input) : input;
    const go = () => plainFetch(moved instanceof Request ? moved : url, init);
    return kept ? kept.then(go) : go();
  };
  const { open, send } = XMLHttpRequest.prototype;
  const whole = new WeakSet<XMLHttpRequest>();
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body) {
    if (!kept || whole.has(this)) return send.call(this, body);
    void kept.then(() => {
      // One given up meanwhile is not opened any more.
      if (this.readyState === XMLHttpRequest.OPENED) send.call(this, body);
    });
  };
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    async?: boolean,
    user?: string | null,
    password?: string | null,
  ) {
    if (async === false) whole.add(this);
    else whole.delete(this);
    open.call(this, method, reached(url), async ?? true, user, password);
  };
}

/** Whether the frame itself can go to `url`, rather than Adroit's window having to take it there. */
const goesItself = (url: string): boolean => {
  const at = new URL(url, document.baseURI);
  if (at.origin === location.origin || !/^(https?|adroit-site):$/.test(at.protocol)) return true;
  // The address of a frame inside the page is not the tab's to follow.
  return parent !== top && machine !== undefined && at.protocol === "adroit-site:";
};

/**
 * Has the window take the tab to `url`, or open it in one. A frame inside the
 * page goes to another port itself where it can, unless it leads `up`.
 */
const leads = (url: string, tab: boolean, up: boolean) => {
  const { href } = new URL(url, document.baseURI);
  if (!tab && !up && parent !== top && isLocal(href)) {
    if (machine !== undefined && isShown(href)) location.assign(schemeUrl(href, machine));
    return;
  }
  channel.tell({ kind: "leads", url: href, tab });
};

/** Whether a frame of the site's is called `name`, which the browser then finds by itself. */
const named = (name: string): boolean => {
  for (let one: Window = window; one !== top; one = one.parent) {
    if (one.name === name) return true;
    try {
      if ([...one.document.querySelectorAll("iframe")].some((frame) => frame.name === name))
        return true;
    } catch {
      return false;
    }
  }
  return false;
};

const linkOf = (event: Event) =>
  event
    .composedPath()
    .find((one): one is HTMLAnchorElement => one instanceof HTMLAnchorElement && one.href !== "");

addEventListener("click", (event) => {
  if (event.defaultPrevented) return;
  const link = linkOf(event);
  if (!link || link.hasAttribute("download") || /^(javascript|blob|data):/.test(link.href)) return;
  const asked = event.metaKey || event.ctrlKey;
  if (!asked && link.target && named(link.target) && goesItself(link.href)) return;
  const tab = asked || !["", "_self", "_top", "_parent"].includes(link.target);
  const up = link.target === "_top" || link.target === "_parent";
  if (!tab && goesItself(link.href) && (!up || parent === top)) {
    // Only the frame itself can be led by the site, never what shows it.
    if (!up) return;
    event.preventDefault();
    location.assign(link.href);
    return;
  }
  event.preventDefault();
  leads(link.href, tab, up);
});
addEventListener("auxclick", (event) => {
  const link = linkOf(event);
  if (!link || event.defaultPrevented || event.button !== 1) return;
  event.preventDefault();
  leads(link.href, true, false);
});
window.open = (url, target = "_blank", features) => {
  if (url === undefined || url === "") return null;
  if (named(target) && goesItself(String(url)))
    return plainOpen.call(window, url, target, features);
  if (["_self", "_top", "_parent"].includes(target)) {
    if (goesItself(String(url))) location.assign(url);
    else leads(String(url), false, target !== "_self");
    return window;
  }
  if (navigator.userActivation.isActive) leads(String(url), true, false);
  return null;
};

if (parent === top && !starting.leading) {
  let at = "";
  let title = "";
  const tell = (how: How, loading = document.readyState !== "complete") => {
    const now = `${loading} ${location.href}`;
    if (now === at) return;
    at = now;
    channel.tell({ kind: "at", url: location.href, loading, how });
    if (title) channel.tell({ kind: "titled", title });
  };
  for (const [name, how] of [
    ["pushState", "pushes"],
    ["replaceState", "replaces"],
  ] as const) {
    const change = history[name];
    history[name] = function (this: History, ...given: Parameters<History["pushState"]>) {
      change.apply(this, given);
      tell(how);
    };
  }
  const titled = () => {
    if (document.title === title) return;
    title = document.title;
    channel.tell({ kind: "titled", title });
  };
  for (const type of ["popstate", "hashchange"]) addEventListener(type, () => tell("steps"));
  addEventListener("pageshow", () => tell("loads"));
  addEventListener("load", () => {
    titled();
    tell("loads", false);
    if (starting.missed !== undefined) channel.tell({ kind: "missed", reason: starting.missed });
  });
  addEventListener("beforeunload", (event) => {
    if (!event.defaultPrevented) tell("loads", true);
  });
  document.addEventListener("DOMContentLoaded", () => {
    titled();
    new MutationObserver(titled).observe(document.head, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  tell(stepped() ? "steps" : "loads", true);
}
