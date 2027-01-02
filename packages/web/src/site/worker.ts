// The worker of a browser's frame: it answers every request of the site's
// documents through the ports they gave it to Adroit's window, which asks the
// machine. A browser stops a worker whenever it likes, and what it knew goes
// with it: what it needs is asked of the documents again.

import { isLocal } from "../page-address.ts";
import {
  FRAME_PATH,
  type Headers as HeaderList,
  type Mine,
  ofAdroit,
  type Reach,
  type Wanted,
} from "./channel.ts";
import { PORTS_PATH } from "./origins.ts";
import { Channel } from "./requests.ts";

interface Client {
  id: string;
  postMessage(message: unknown): void;
}
interface ExtendableEvent extends Event {
  waitUntil(done: Promise<unknown>): void;
}
interface FetchEvent extends ExtendableEvent {
  request: Request;
  clientId: string;
  resultingClientId: string;
  respondWith(answer: Promise<Response>): void;
}
interface WorkerMessage extends ExtendableEvent {
  data: unknown;
  source: Client | null;
  ports: readonly MessagePort[];
}
interface WorkerScope {
  location: Location;
  clients: { claim(): Promise<void>; get(id: string): Promise<Client | undefined> };
  skipWaiting(): Promise<void>;
  addEventListener(type: "install" | "activate", heard: (event: ExtendableEvent) => void): void;
  addEventListener(type: "message", heard: (event: WorkerMessage) => void): void;
  addEventListener(type: "fetch", heard: (event: FetchEvent) => void): void;
}
declare const self: WorkerScope;

/** How long a document has to give its port. */
const GIVES_MS = 5_000;

/** The ports of the documents and workers that gave theirs, or came from one that did. */
const channels = new Map<string, Channel>();
/** Every port that may have an answer under way. */
const all = new Set<Channel>();
/** The documents about to be asked for, by address, and the port to ask each over. */
const awaited = new Map<string, { channel: Channel; kept: number | undefined }[]>();
/** Requests for documents that came before it was known whose they are. */
const kept = new Map<number, Request>();
const waiting = new Map<string, (channel: Channel) => void>();
let last: Channel | undefined;
let count = 0;

self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("message", (event) => {
  if (ofAdroit(event.data, "retire"))
    for (const channel of all) channel.end("another worker takes its place");
  const [port, done] = event.ports;
  if (!port || !ofAdroit(event.data, "mine")) return;
  const mine: Mine = event.data;
  const channel = new Channel(port);
  all.add(channel);
  last = channel;
  if (mine.next !== undefined) {
    awaited.set(mine.next, [...(awaited.get(mine.next) ?? []), { channel, kept: mine.kept }]);
  } else if (event.source) {
    channels.set(event.source.id, channel);
    waiting.get(event.source.id)?.(channel);
  }
  done?.postMessage(null);
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const own = url.origin === self.location.origin;
  const ours = url.pathname.startsWith(FRAME_PATH) && !url.pathname.startsWith(PORTS_PATH);
  if (own ? ours : !isLocal(url.href)) return;
  if (event.request.mode === "navigate") {
    if (own) event.respondWith(page(event));
    return;
  }
  event.respondWith(part(event));
});

async function page(event: FetchEvent): Promise<Response> {
  const address = event.request.url.replace(/#.*/, "");
  // A tab can be closed between its asking and this.
  const [next, ...others] = (awaited.get(address) ?? []).filter(({ channel }) => !channel.over);
  if (!next) {
    awaited.delete(address);
    // Asked for by the document before, which stays when it is given a file to save.
    const before = channels.get(event.clientId);
    return before ? ask(event, before, event.request, "page") : standIn(event.request);
  }
  if (others.length > 0) awaited.set(address, others);
  else awaited.delete(address);
  const asked = (next.kept !== undefined && kept.get(next.kept)) || event.request;
  if (next.kept !== undefined) kept.delete(next.kept);
  return ask(event, next.channel, asked, "page");
}

/** A document that says whose it is, and then asks for the one `request` is for again. */
function standIn(request: Request): Response {
  let posted = "";
  if (request.method !== "GET") {
    kept.set(++count, request.clone());
    posted = ` data-kept="${count}"`;
  }
  return new Response(
    `<!doctype html><meta charset="utf-8"><script src="${FRAME_PATH}frame.js"${posted}></script>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

async function part(event: FetchEvent): Promise<Response> {
  const { request } = event;
  const channel = await channelOf(event.clientId);
  // A script run by itself asks as the document that started it.
  if (event.resultingClientId) channels.set(event.resultingClientId, channel);
  const reach: Reach = request.mode === "no-cors" && request.destination ? "element" : "script";
  return ask(event, channel, request, reach);
}

async function channelOf(id: string): Promise<Channel> {
  const known = channels.get(id);
  if (known) return known;
  const client = id ? await self.clients.get(id) : undefined;
  const given =
    client &&
    (await new Promise<Channel | undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), GIVES_MS);
      const before = waiting.get(id);
      waiting.set(id, (channel) => {
        clearTimeout(timer);
        waiting.delete(id);
        before?.(channel);
        resolve(channel);
      });
      const wanted: Wanted = { adroit: "wanted" };
      client.postMessage(wanted);
    }));
  const channel = given ?? last;
  if (!channel || channel.over) throw new TypeError("Adroit does not know whose request this is");
  return channel;
}

async function ask(
  event: FetchEvent,
  channel: Channel,
  request: Request,
  reach: Reach,
): Promise<Response> {
  const headers: HeaderList = [...request.headers];
  const body = /^(GET|HEAD)$/.test(request.method) ? undefined : await request.arrayBuffer();
  const answer = await channel.ask(
    {
      method: request.method,
      url: request.url,
      headers,
      ...(body?.byteLength ? { body } : {}),
      reach,
      credentials: request.credentials === "include",
      ...(request.referrer ? { referrer: request.referrer } : {}),
    },
    request.signal,
  );
  event.waitUntil(answer.ended);
  const bodiless = request.method === "HEAD" || [204, 205, 304].includes(answer.status);
  return new Response(bodiless ? null : answer.body, {
    status: answer.status,
    headers: answer.headers,
  });
}
