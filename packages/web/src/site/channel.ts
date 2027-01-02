// What the documents and the worker of a web page's frame say to Adroit's
// window, each over a message port of its own, and what the window answers.
// An address at the frame's own origin stands for the site's there: only the
// window turns one into the other.

import type { How } from "./steps.ts";

/** Where the fixed files of a frame are, at the origin it has to itself. */
export const FRAME_PATH = "/.adroit/";

export type Headers = [name: string, value: string][];

/** How much of an answer the asking document may see. */
export type Reach =
  /** A document of its own, to be drawn. */
  | "page"
  /** What a script reads. */
  | "script"
  /** What an element loads, which no script reads. */
  | "element";

export type Asked =
  | {
      kind: "request";
      id: number;
      method: string;
      url: string;
      headers: Headers;
      body?: ArrayBuffer;
      reach: Reach;
      /** Whether cookies go to another port than the document's. */
      credentials?: boolean;
      referrer?: string;
    }
  /** Gives a request up. */
  | { kind: "stop"; id: number }
  | { kind: "socket"; id: number; url: string; protocols: string[] }
  | { kind: "say"; id: number; data: string | ArrayBuffer }
  | { kind: "close"; id: number; code: number; reason: string }
  /** The document the tab shows is at `url` now. */
  | { kind: "at"; url: string; loading: boolean; how: How }
  | { kind: "titled"; title: string }
  /** The document stands for one that could not be had. */
  | { kind: "missed"; reason: string }
  /** A script set a cookie. */
  | { kind: "cookie"; set: string }
  /** The document leads to `url`, which its frame cannot go to by itself. */
  | { kind: "leads"; url: string; tab: boolean }
  /** The document is left, and nothing it asked for is waited for. */
  | { kind: "gone" };

export type Told =
  | { kind: "head"; id: number; status: number; headers: Headers }
  | { kind: "data"; id: number; bytes: Uint8Array<ArrayBuffer> }
  | { kind: "end"; id: number }
  | { kind: "failed"; id: number; reason: string }
  | { kind: "open"; id: number; protocol: string }
  | { kind: "said"; id: number; data: string | ArrayBuffer }
  | { kind: "closed"; id: number; code: number; reason: string; clean: boolean }
  /** A cookie a script set was taken, and goes with what is asked from now on; scripts see `value` now. */
  | { kind: "kept"; value: string }
  /** The window answers nothing more over the port. */
  | { kind: "over" }
  /** The cookies scripts see changed. */
  | { kind: "cookies"; value: string };

/** What a frame's document asks the window for, with the port to answer on. */
export type Hello =
  | {
      adroit: "channel";
      /** The document's path, which says what cookies are its. */
      path?: string;
      /** The document was come to by a step back or forward. */
      stepped?: boolean;
      /** The document only leads on, and has taken the place of the page that led to it. */
      leading?: boolean;
    }
  | { adroit: "failed"; reason: string };

/** What the script in each of a site's documents starts with, beside it in the document. */
export interface Starting {
  /** The cookies its scripts see. */
  cookies: string;
  /** The machine whose ports are each an origin here, where the frame has an address for each. */
  machine?: string;
  /** The document only leads on to another. */
  leading?: boolean;
  /** Why the document stands for another, which could not be had. */
  missed?: string;
}

/** What a document tells the frame's worker, with its own port to the window. */
export interface Mine {
  adroit: "mine";
  /** The address whose next document is to be asked for over that port. */
  next?: string;
  /** What the worker kept the request for that document under. */
  kept?: number;
}

/**
 * What a document tells the worker that runs when another build's waits to
 * take its place, which a browser leaves waiting for as long as one answer is
 * under way.
 */
export interface Retire {
  adroit: "retire";
}

/** What the worker asks a document for: a port to the window, as it has none for it. */
export interface Wanted {
  adroit: "wanted";
}

/** Whether `data` is one of Adroit's own messages of a frame. */
export function ofAdroit<Kind extends string>(data: unknown, kind: Kind): data is { adroit: Kind } {
  return typeof data === "object" && data !== null && "adroit" in data && data.adroit === kind;
}
