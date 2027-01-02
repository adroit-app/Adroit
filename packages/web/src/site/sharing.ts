// What a site lets the pages of another port read, which a browser asks it
// by itself only where the two are origins of their own.

import type { Headers } from "./channel.ts";

const PLAIN_METHODS = new Set(["GET", "HEAD", "POST"]);
const PLAIN_TYPES = /^(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\b/i;
/** What a script may set without asking, and what the browser sets and not the script. */
const PLAIN_HEADERS =
  /^(accept|accept-language|content-language|range|user-agent|cache-control|pragma|priority|dnt|last-event-id|sec-.*|save-data)$/;

const held = (headers: Headers, name: string) =>
  headers.find(([one]) => one.toLowerCase() === name)?.[1];
const listed = (headers: Headers, name: string) =>
  (held(headers, name) ?? "").split(",").map((one) => one.trim().toLowerCase());

/** The headers of a request that another port's site is asked about first. */
export function unusualHeaders(headers: Headers): string[] {
  return headers
    .filter(
      ([name, value]) =>
        !PLAIN_HEADERS.test(name.toLowerCase()) &&
        !(name.toLowerCase() === "content-type" && PLAIN_TYPES.test(value)),
    )
    .map(([name]) => name.toLowerCase())
    .sort();
}

/** Whether the site is asked before a request of `method` with `headers` is made to it at all. */
export function askedFirst(method: string, headers: Headers): boolean {
  return !PLAIN_METHODS.has(method) || unusualHeaders(headers).length > 0;
}

/** Whether the answer with `headers` may be read by a page at `origin`. */
export function shares(headers: Headers, origin: string, credentials: boolean): boolean {
  const allowed = held(headers, "access-control-allow-origin");
  if (credentials && held(headers, "access-control-allow-credentials") !== "true") return false;
  return allowed === origin || (allowed === "*" && !credentials);
}

/** Whether the answer with `headers` to being asked first allows the request. */
export function allows(headers: Headers, method: string, unusual: string[]): boolean {
  const methods = listed(headers, "access-control-allow-methods");
  const names = listed(headers, "access-control-allow-headers");
  const any = (list: string[]) => list.includes("*");
  return (
    (PLAIN_METHODS.has(method) || any(methods) || methods.includes(method.toLowerCase())) &&
    unusual.every((name) => names.includes(name) || (any(names) && name !== "authorization"))
  );
}
