// The desktop app gives each port of each machine an origin of its own, under
// a scheme of its own, named after both so that either can be read from it.

import { isLocal } from "../page-address.ts";
import { FRAME_PATH } from "./channel.ts";

export const SITE_SCHEME = "adroit-site";

/** Enough of a machine's key to tell it from the others; a label takes no whole one. */
const KEY_LENGTH = 32;

/** What a machine is called in the origins of its ports. */
export const machineLabel = (server: string): string => server.slice(0, KEY_LENGTH).toLowerCase();

/** Whether a frame can show `url`: what a machine serves itself over plain HTTP, and nothing else. */
export const isShown = (url: string): boolean => isLocal(url) && new URL(url).protocol === "http:";

/** `url` of the machine `machine` at the origin its port has here; one that is not the machine's own stays. */
export function schemeUrl(url: string, machine: string): string {
  const one = new URL(url);
  if (!isLocal(url) || one.protocol !== "http:") return url;
  const host = /^\[::1?\]$/.test(one.hostname) ? "v6" : one.hostname;
  return `${SITE_SCHEME}://${host}.${one.port || 80}.${machine}${one.pathname}${one.search}${one.hash}`;
}

/** The address a machine knows `url` by, and which machine; none for one that is no port's. */
export function siteUrl(url: string): { url: string; machine: string } | undefined {
  const [, name, rest] = /^adroit-site:\/\/([^/?#]+)(.*)$/.exec(url) ?? [];
  const [, host, port, machine] = /^(.+)\.(\d+)\.([^.]+)$/.exec(name ?? "") ?? [];
  if (host === undefined || port === undefined || machine === undefined) return undefined;
  const at = `http://${host === "v6" ? "[::1]" : host}:${port}${rest}`;
  return URL.canParse(at) && isLocal(at) ? { url: new URL(at).href, machine } : undefined;
}

/** Where a browser's frame has the other ports of the machine: under a path of its one origin. */
export const PORTS_PATH = `${FRAME_PATH}at/`;

/**
 * `url` of another port as a path of the frame's own origin. A browser may
 * refuse a page over https one over http before its worker is asked.
 */
export function pathUrl(url: string): string {
  const one = new URL(url);
  if (!isLocal(url) || one.protocol !== "http:") return url;
  return `${PORTS_PATH}${one.host}${one.pathname}${one.search}${one.hash}`;
}

/** The address of the port that `path` stands for, if it does for one. */
export function pathPort(path: string): string | undefined {
  if (!path.startsWith(PORTS_PATH)) return undefined;
  const url = `http://${path.slice(PORTS_PATH.length)}`;
  return URL.canParse(url) && isLocal(url) ? url : undefined;
}
