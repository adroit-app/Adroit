// The address a machine gives the frames of web page tabs for browsers on
// other devices, as its server tells of it and turns it on and off.

import { element } from "../dom.ts";
import { icon } from "../icons.ts";
import type { AskServer } from "../server.ts";

/** How it stands on the machine. */
export interface SitesAccess {
  on: boolean;
  address?: string;
  /** Whether Adroit turned it on, and so can turn it off. */
  made_here: boolean;
  /** The address the machine's settings give, which is used instead. */
  given?: string;
  advice?: Advice;
}

/** What stands in the way or is to be known, and what helps. */
export interface Advice {
  text: string;
  command?: string;
  link?: string;
}

/** How it stands now, or after `on` was asked for; throws why that is not known. */
export async function sitesAccess(ask: AskServer, on?: boolean): Promise<SitesAccess> {
  const reply = await ask(
    on === undefined ? { op: "sites_access" } : { op: "set_sites_access", on },
  );
  if (reply.op === "sites_access") return reply;
  throw new Error(reply.op === "refused" ? reply.reason : `the machine answered ${reply.op}`);
}

/** What turning it on does on `machine`, for someone who has not set up such a thing. */
export function accessOpens(machine: string): string {
  return `Turning it on opens one more HTTPS port on ${machine}, with Tailscale. Only devices on your own Tailscale network reach it, and it serves only the fixed files that show pages, never a site itself.`;
}

export const ACCESS_WHY =
  "A site is shown at an address apart from Adroit's own, so that it cannot read the keys Adroit keeps in the browser.";

/** `advice` with its command to copy and its page to open. */
export function advised({ text, command, link }: Advice): HTMLElement {
  const parts: HTMLElement[] = [element("p", {}, text)];
  if (command) {
    const copy = element(
      "button",
      { type: "button", className: "icon-button", title: "Copy", ariaLabel: "Copy the command" },
      icon("copy", 14),
    );
    copy.addEventListener("click", () => void navigator.clipboard.writeText(command));
    parts.push(element("div", { className: "advice-command" }, element("code", {}, command), copy));
  }
  // Only a page of the web: the machine names it, which may be another's.
  if (link && /^https:\/\//.test(link))
    parts.push(
      element(
        "p",
        {},
        element("a", { href: link, target: "_blank", rel: "noopener noreferrer" }, link),
      ),
    );
  return element("div", { className: "advice" }, ...parts);
}
