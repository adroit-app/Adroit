// The frames a window shows what machines serve to themselves in. Each is at
// an origin that is not the window's, so that a site reads nothing of
// Adroit's: in a browser the one the machine serves for it, in the desktop
// app one of a scheme of its own.

import type { Invoke } from "@adroit/link/shell";
import { element } from "../dom.ts";
import { isLocal } from "../page-address.ts";
import type { DrawnPage, DrawPage, PageHeard } from "../web-page.ts";
import { type Asked, FRAME_PATH, type Headers, ofAdroit, type Reach } from "./channel.ts";
import { isShown, machineLabel, pathPort, SITE_SCHEME, schemeUrl, siteUrl } from "./origins.ts";
import { type Asker, type Landing, landingOf, type Site } from "./site.ts";
import { type How, Steps } from "./steps.ts";

/**
 * What a site may do in its frame. Never `allow-top-navigation`: in the
 * desktop app the window's own document has the key of the shell's commands,
 * and a site led there by one press would be that document.
 */
const ALLOWED = "allow-scripts allow-same-origin allow-forms allow-modals allow-downloads";

/** Where a browser's frames are, or what says why it has none, given what looks for them again. */
export type Whereabouts = { base: string } | Missing;

interface Missing {
  missing(again: () => void): Node;
}

interface Shown {
  frame: HTMLIFrameElement;
  /** What the frame's address `url` is at the site, given where the message came from. */
  known(url: string, origin: string): string;
  /** Whether a document of `origin` is one of this frame's. */
  expects(origin: string): boolean;
  site: Site;
  /** Whether the documents themselves ask over their ports, and no worker for them. */
  scripts: boolean;
  /** The address of the document it shows. */
  now: string;
  /** Whether the next document is come to by a step back or forward. */
  stepped: boolean;
  /** Told what a document asks, `own` when it is the one the tab shows and not one inside it. */
  hears(asked: Asked, own: boolean): void;
  /** As an `Asker` is told it, and whether an empty document has taken the place of the one before. */
  lands(url: string, landing: Landing, replaced: boolean): void;
  /** Whether the document it shows tells of itself. */
  tells: boolean;
  /** Whether that document only leads on, in the place of the page that led to it. */
  leading: boolean;
  failed(reason: string): void;
  /** Whether it has shown a document of the site's. */
  drew: boolean;
  /** Says why what the user went on to is not shown. */
  refused(reason: string): void;
  /** The documents that told of themselves and not yet that they are gone. */
  documents: Set<{ origin: string }>;
  /** Lets go of the documents' ports. */
  closing: (() => void)[];
}

const shown = new Set<Shown>();

/** Hears every frame's documents, for as long as the window is there. */
function listen(): void {
  for (const press of ["pointerdown", "keydown"])
    addEventListener(
      press,
      () => {
        pressedHere = performance.now();
      },
      { capture: true },
    );
  addEventListener("message", ({ data, source, origin, ports }) => {
    const channel = ofAdroit(data, "channel");
    if (!channel && !ofAdroit(data, "failed")) return;
    // A document inside another of the site's asks for itself.
    for (let one = source; one && one !== window && "parent" in one; one = one.parent) {
      const found = [...shown].find(({ frame }) => frame.contentWindow === one);
      if (found) {
        if (!found.expects(origin)) return;
        const [port] = ports;
        // Another document inside the site's says nothing of the tab.
        const own = source === found.frame.contentWindow;
        if (!channel) found.failed("reason" in data ? String(data.reason) : "");
        else if (port) {
          const known = (url: string) => found.known(url, origin);
          const from = new URL(known(`${origin}/`));
          if ("path" in data && typeof data.path === "string") from.pathname = data.path;
          const here = { origin: from.origin };
          if ("path" in data) {
            found.documents.add(here);
            if (own) found.tells = true;
            if (own) found.leading = "leading" in data;
          }
          if (own && "stepped" in data) found.stepped = data.stepped === true;
          const hears: Asker["hears"] = (asked) => {
            if (asked.kind === "gone") {
              if (found.documents.delete(here)) giveUp(found.site, from.origin);
            } else if (own || asked.kind === "leads") found.hears(asked, own);
          };
          const replaced = !("path" in data) || "leading" in data;
          const lands: Asker["lands"] = (url, landing) =>
            own && found.lands(url, landing, replaced);
          const { scripts, site } = found;
          found.closing.push(site.serve(port, { known, from: from.href, scripts, hears, lands }));
        }
        return;
      }
      if (one === one.parent) return;
    }
  });
}
let listening = false;

/** What the shell's frames ask for and have no answer to yet, which the shell never gives up itself. */
interface Waiting {
  site: Site;
  /** The origin of the document that asks. */
  from: string;
  /** The frames one of which asks for a document, when that is what is asked for. */
  frames?: Shown[];
  ended: AbortController;
}
const waiting = new Set<Waiting>();

/** Gives up what documents at `from` wait for once none is there, and all that is asked of a site no frame shows. */
function giveUp(site: Site, from: string): void {
  const frames = [...shown].filter((one) => one.site === site);
  const there = frames.some(({ documents }) => [...documents].some((one) => one.origin === from));
  for (const one of waiting) {
    if (one.site !== site) continue;
    const left = one.frames?.length
      ? !one.frames.some((by) => shown.has(by))
      : !one.frames && one.from === from && !there;
    if (frames.length === 0 || left) one.ended.abort();
  }
}

/** How long a browser lets a press speak for what comes after it. */
const PRESS_MS = 5_000;
/** A page opens one tab for a press, and nobody presses faster. */
const OPENS_MS = 500;
let pressedHere = Number.NEGATIVE_INFINITY;
let opened = Number.NEGATIVE_INFINITY;

/** Whether what the user types goes to `frame`. */
function isFocused(frame: HTMLIFrameElement): boolean {
  const root = frame.getRootNode();
  return "activeElement" in root && root.activeElement === frame;
}

/**
 * Whether the user pressed in `frame` just now. The browser tells only of a
 * press somewhere in the window, so a page that takes the focus right after one
 * outside it passes, for the one tab a press is good for.
 */
function pressedIn(frame: HTMLIFrameElement): boolean {
  const now = performance.now();
  if (!navigator.userActivation.isActive || now - opened < OPENS_MS) return false;
  if (!isFocused(frame) && now - pressedHere < PRESS_MS) return false;
  opened = now;
  return true;
}

/** A connection's address as that of a request: a page over https asks for both over it. */
const plainly = (url: string) => url.replace(/^wss?:/, "http:");

/** How one kind of window puts a site's address in a frame. */
interface Way {
  /** The address a frame shows `url` at; each asked anew, as where it is may change. */
  address(url: string): Promise<string | Missing>;
  known: Shown["known"];
  expects: Shown["expects"];
  site: Site;
  scripts: boolean;
}

function draws(way: (first: string) => Way): DrawPage {
  return (first: string, heard: PageHeard): DrawnPage => {
    if (!listening) {
      listening = true;
      listen();
    }
    const room = element("div", { className: "web-page-room", tabIndex: -1 });
    const steps = new Steps();
    let one: Shown | undefined;
    let turn = 0;
    let refusal: string | undefined;
    /** When a page that led to a file was last brought back, which may lead there by itself once more. */
    let back = Number.NEGATIVE_INFINITY;
    /** The frame that asked for a file, which a browser yet to save it drops once its frame is gone. */
    let saves: { frame: HTMLElement; end(): void } | undefined;
    const leave = (saving = false) => {
      saves?.end();
      saves = undefined;
      if (!one) return;
      const left = one;
      one = undefined;
      shown.delete(left);
      const end = () => {
        for (const close of left.closing) close();
        for (const { origin } of left.documents) giveUp(left.site, origin);
        giveUp(left.site, new URL(left.now).origin);
        left.frame.remove();
      };
      if (!saving) return end();
      left.frame.style.display = "none";
      saves = { frame: left.frame, end };
    };
    const puts = (node: Node) => {
      for (const child of [...room.children]) if (child !== saves?.frame) child.remove();
      room.append(node);
    };
    const load = async (url: string, saving = false) => {
      const mine = ++turn;
      heard.at(url, true);
      leave(saving);
      if (!isShown(url)) {
        heard.failed("only a page served over http on localhost is shown here");
        return;
      }
      const made = way(url);
      let address: Awaited<ReturnType<Way["address"]>>;
      try {
        address = await made.address(url);
      } catch (error) {
        if (mine === turn) heard.failed(error instanceof Error ? error.message : String(error));
        return;
      }
      if (mine !== turn) return;
      if (typeof address !== "string") {
        heard.at(url, false);
        puts(address.missing(() => void load(url)));
        return;
      }
      const frame = element("iframe", { title: "Web page" });
      frame.setAttribute("sandbox", ALLOWED);
      frame.allow = "clipboard-write; fullscreen";
      let loading = true;
      /** Whether the document is yet to tell that it goes on, when it is known already that it stays. */
      let overtaken = false;
      const at = (url: string, how: How, now: boolean) => {
        const late = overtaken && now && url === here.now;
        overtaken = false;
        if (late) return;
        loading = now;
        steps.came(url, here.stepped ? "steps" : how, loading);
        here.stepped = false;
        here.now = url;
        here.drew = true;
        heard.at(url, loading);
        if (loading || refusal === undefined) return;
        heard.refused(refusal);
        refusal = undefined;
      };
      let untold: string | undefined;
      frame.addEventListener("load", () => {
        if (one === here && !here.tells && untold !== undefined) at(untold, "loads", false);
        untold = undefined;
        here.tells = false;
      });
      const here: Shown = {
        ...made,
        frame,
        now: url,
        stepped: false,
        drew: false,
        tells: false,
        leading: false,
        documents: new Set(),
        lands(url, landing, replaced) {
          if (one !== here) return;
          untold = landing === "untold" ? url : undefined;
          if (landing === "stays") {
            overtaken ||= !loading;
            loading = false;
            heard.at(here.now, false);
          } else if (landing === "saved") {
            if (!replaced || !here.drew) return;
            const since = performance.now() - back;
            // A press from before it was brought back still counts for a while.
            if (since === Infinity || (since > PRESS_MS && navigator.userActivation.isActive)) {
              back = performance.now();
              void load(here.now, true);
            } else {
              here.drew = false;
              heard.failed("it goes on to a file to save by itself");
            }
          }
        },
        closing: [],
        failed: heard.failed,
        refused(reason) {
          if (!here.drew) heard.failed(reason);
          // Told of once the page is there again, as loading it takes the note away.
          else if (one !== here) refusal = reason;
          else heard.refused(reason);
        },
        hears(asked, own) {
          if (one !== here) return;
          if (asked.kind === "at") {
            at(asked.url, asked.how, asked.loading);
          } else if (asked.kind === "titled") heard.titled(asked.title);
          else if (asked.kind === "missed") heard.failed(asked.reason);
          else if (asked.kind === "leads") {
            if (!/^https?:/.test(asked.url)) return;
            if (!asked.tab && isLocal(asked.url)) {
              if (own || pressedIn(frame)) go(asked.url);
            }
            // The document asks for a press first, as a browser does; here the site cannot leave that out.
            else if (pressedIn(frame)) heard.opens(asked.url);
          }
        },
      };
      one = here;
      shown.add(here);
      frame.src = address;
      puts(frame);
    };
    const go = (url: string) => {
      back = Number.NEGATIVE_INFINITY;
      steps.ask(url);
      void load(url);
    };
    go(first);
    return {
      element: room,
      go,
      step(step) {
        const url = steps.step(step === "again" ? 0 : step === "back" ? -1 : 1);
        back = Number.NEGATIVE_INFINITY;
        if (url !== undefined) void load(url);
      },
      focus: () => (one?.frame ?? room).focus({ preventScroll: true }),
      close() {
        turn++;
        leave();
      },
    };
  };
}

/** Draws in a browser, in frames at the origin `where` finds. */
export function browserFrames(site: Site, where: () => Promise<Whereabouts>): DrawPage {
  let count = 0;
  return draws((first) => {
    let base = "";
    const at = new URL(first).origin;
    return {
      site,
      scripts: false,
      async address(url) {
        const found = await where();
        if ("missing" in found) return found;
        base = new URL(found.base).origin;
        const { pathname, search, hash } = new URL(url);
        const path = encodeURIComponent(pathname + search + hash);
        return `${base}${FRAME_PATH}index.html?${++count}#${path}`;
      },
      expects: (origin) => origin === base,
      known(url) {
        const { host, pathname, search, hash } = new URL(url);
        // A site that knows itself to be on http connects by `ws:`, whatever the frame is served by.
        const own = host === new URL(base).host;
        const rest = pathname + search + hash;
        return own ? (pathPort(rest) ?? at + rest) : plainly(url);
      },
    };
  });
}

/** Draws in the desktop app, where each port of `server` has an origin of its own. */
export function schemeFrames(site: Site, server: string): DrawPage {
  const machine = machineLabel(server);
  return draws(() => ({
    site,
    scripts: true,
    address: async (url) => schemeUrl(url, machine),
    expects: (origin) => siteUrl(`${origin}/`)?.machine === machine,
    known: (url) => siteUrl(url.replace(/^(wss?|https?):/, `${SITE_SCHEME}:`))?.url ?? plainly(url),
  }));
}

/** The event the app's shell tells the window of a frame's request with. */
export const SCHEME_REQUEST = "site-request";

/** A request the app's shell took for a frame, whose answer the window gives. */
export interface SchemeRequest {
  id: number;
  method: string;
  url: string;
  headers: Headers;
  body: boolean;
}

/**
 * Waits until the messages sent over ports by now have been heard: a request
 * comes by the shell, and overtakes the cookie its page set just before it.
 */
const heardSoFar = (): Promise<void> =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });

/** Which of `frames` is likely to go on to `url`: one in use, and above all one of the same port. */
export function likelyAsked<Frame extends { now: string }>(
  frames: Frame[],
  url: string,
  isUsed: (frame: Frame) => boolean,
): Frame[] {
  const same = frames.filter(({ now }) => new URL(now).origin === new URL(url).origin);
  const used = (same.length > 0 ? same : frames).filter(isUsed);
  return used.length > 0 ? used : same;
}

/** The frames of `site` likely to ask for a document at `url`, as the shell does not say which does. */
function asking(site: Site, url: string): Shown[] {
  const frames = [...shown].filter((one) => one.site === site);
  const made = frames.filter(({ now, drew }) => !drew && now.replace(/#.*/, "") === url);
  return made.length > 0 ? made : likelyAsked(frames, url, ({ frame }) => isFocused(frame));
}

/** What a web engine accepts as a document to draw, which no script's request says by itself. */
const DRAWN = "text/html,application/xhtml+xml,application/xml;q=0.9,";

/** Answers what the shell's frames ask, for the machines `siteOf` knows. */
export function answerFrames(
  shell: Invoke,
  siteOf: (machine: string) => Site | undefined,
): (request: SchemeRequest) => void {
  const answer = async ({ id, method, url, headers, body }: SchemeRequest) => {
    const asked = siteUrl(url);
    const open = asked && [...shown].some((one) => one.expects(new URL(url).origin));
    const site = open ? siteOf(asked.machine) : undefined;
    if (!asked || !site) throw new Error("no page of that machine is shown");
    const said = (name: string) => headers.find(([one]) => one.toLowerCase() === name)?.[1];
    const referrer = siteUrl(said("referer") ?? "")?.url;
    const from = siteUrl(`${said("origin") ?? ""}/`)?.url ?? referrer ?? asked.url;
    const reach: Reach = said("accept")?.startsWith(DRAWN) ? "page" : "script";
    const held = body ? await shell<ArrayBuffer>("site_body", { id }) : undefined;
    await heardSoFar();
    const sender = siteUrl(`${said("origin") ?? ""}/`);
    if (sender && sender.machine !== asked.machine)
      throw new Error("a page of another machine asks for it");
    const ended = new AbortController();
    const frames = reach === "page" ? asking(site, asked.url) : undefined;
    const one: Waiting = {
      site,
      from: new URL(from).origin,
      ...(frames ? { frames } : {}),
      ended,
    };
    waiting.add(one);
    try {
      const given = await site.ask(
        {
          method,
          url: asked.url,
          headers,
          ...(held?.byteLength ? { body: held } : {}),
          reach,
          // A page of another port reads the answer only where the site shares it with cookies.
          credentials: method !== "OPTIONS",
          from,
          ...(referrer === undefined ? {} : { referrer }),
          machine: asked.machine,
        },
        ended.signal,
      );
      if (frames) {
        const landing = landingOf(given);
        for (const one of frames) {
          one.lands(asked.url, landing, one.leading);
          // Nothing comes instead here, so there is nothing to wait for.
          if (landing === "stays") one.lands(asked.url, "saved", one.leading);
          if (landing !== "stays" || given.status >= 204) continue;
          // Which of several tabs asked is not known, and the others led nowhere.
          if (frames.length === 1) one.refused("it is a file to save, which the app does not do");
          else if (one.drew)
            one.refused("this tab or another went to a file to save, which the app does not do");
        }
        // With nothing to draw, the document before stays.
        if (landing === "stays") {
          ended.abort();
          return { status: 204, headers: [], whole: new Uint8Array() };
        }
      }
      const whole = new Uint8Array(await new Response(streamed(given.body)).arrayBuffer());
      return { ...given, whole };
    } finally {
      waiting.delete(one);
    }
  };
  return (request) => {
    void (async () => {
      let status = 502;
      let headers: Headers = [["content-type", "text/plain; charset=utf-8"]];
      let whole: Uint8Array;
      try {
        ({ status, headers, whole } = await answer(request));
      } catch (error) {
        whole = new TextEncoder().encode(error instanceof Error ? error.message : String(error));
      }
      await shell("site_answer", whole, {
        // A header holds ASCII alone.
        headers: { site: encodeURIComponent(JSON.stringify({ id: request.id, status, headers })) },
      });
    })().catch((error: unknown) => console.debug("A page's request was not answered", error));
  };
}

function streamed(body: AsyncIterable<Uint8Array<ArrayBuffer>>): ReadableStream {
  const pieces = body[Symbol.asyncIterator]();
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await pieces.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
  });
}
