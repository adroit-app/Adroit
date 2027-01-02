// What of a site's answers a frame is given instead of what the site sent.

import type { Headers, Starting } from "./channel.ts";
import { FRAME_PATH } from "./channel.ts";
import { pathUrl, schemeUrl } from "./origins.ts";

/** What is not the page's but its connection's, or speaks of an origin and a frame that are not the site's. */
const DROPPED =
  /^(connection|keep-alive|transfer-encoding|content-length|content-encoding|set-cookie|x-frame-options|content-security-policy(-report-only)?|strict-transport-security|cross-origin-(opener|embedder|resource)-policy(-report-only)?|clear-site-data|alt-svc|service-worker-allowed)$/;

export const passedOn = (headers: Headers): Headers =>
  headers.filter(([name]) => !DROPPED.test(name.toLowerCase()));

const attribute = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");

/** The script that runs before any of a document's own. */
const startScript = (starting: Starting) =>
  `<script src="${FRAME_PATH}shim.js" data-adroit="${attribute(JSON.stringify(starting))}"></script>`;

/** Adroit's script put into the HTML `text` begins with, after what says how the rest is drawn. */
export function started(text: string, starting: Starting): string {
  const [head = ""] = /^\uFEFF?(\s|<!--.*?-->)*(<!doctype[^>]*>)?/is.exec(text) ?? [];
  return head + startScript(starting) + text.slice(head.length);
}

const ADDRESS = /(\s(?:src|href|action|poster)\s*=\s*["']?)(http:\/\/[^\s"'<>]+)/gi;
/** What the page is led by rather than made of; a browser's window takes it there itself. */
const LEADS = /^<(a|area|base|form|iframe)\b/i;

/**
 * The HTML `text`, of whole tags, with what it names at other ports of the
 * machine named where those are here: a page of one port often loads
 * another's scripts.
 */
export function reachingPorts(text: string, machine?: string): string {
  return text.replace(/<[a-z][^>]*>/gi, (tag) =>
    machine === undefined && LEADS.test(tag)
      ? tag
      : tag.replace(ADDRESS, (whole, before: string, url: string) => {
          if (!URL.canParse(url)) return whole;
          return before + (machine === undefined ? pathUrl(url) : schemeUrl(url, machine));
        }),
  );
}

/** A document in place of one that could not be had. */
export const missing = (starting: Starting): string =>
  `<!doctype html><meta charset="utf-8">${startScript(starting)}`;

/** A document that goes on to `url`, as the site redirects to, in the frame's own way. */
export function goingOn(url: string, starting: Starting): string {
  const link = `<a href="${attribute(url)}">${attribute(url)}</a>`;
  return `<!doctype html><meta charset="utf-8">${startScript({ ...starting, leading: true })}${link}<script>
const link = document.querySelector("a");
if (!link.hash && location.hash) link.hash = location.hash;
const bare = (url) => url.replace(/#.*/, "");
// Going on to another part of the address it is at already would ask for nothing.
if (bare(link.href) === bare(location.href)) history.replaceState(null, "", "${FRAME_PATH}on");
if (link.origin === location.origin) location.replace(link.href); else link.click();
</script>`;
}
