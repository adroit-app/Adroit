// Where the frames of a browser's web page tabs are, or what sets them up.

import { element } from "../dom.ts";
import { isLocal } from "../page-address.ts";
import type { AskServer } from "../server.ts";
import { ACCESS_WHY, accessOpens, advised, type SitesAccess, sitesAccess } from "./access.ts";
import { FRAME_PATH } from "./channel.ts";
import type { Whereabouts } from "./frames.ts";

/** What the server that serves the window's page tells of the frames it serves. */
export interface Served {
  port?: number;
  address?: string;
}

/** The port of the page's own host a browser elsewhere looks for the frames at. */
const USUAL_PORT = 8443;

/** The origin the frames are at for a window at `page`. */
export function frameOrigin(page: string, { port, address }: Served): string | undefined {
  const { protocol, hostname } = new URL(page);
  if (port === undefined) return undefined;
  if (isLocal(page)) return `${protocol}//${hostname}:${port}`;
  return address ? new URL(address).origin : `https://${hostname}:${USUAL_PORT}`;
}

/** The machine that serves the window's page. */
export interface Home {
  machine: string;
  /** Where its settings are in the window. */
  settings: string;
  ask: AskServer;
}

/** Looks for the frames of the window at `page`, and has the user told when there are none. */
export async function findFrames(page: string, served: Served, home: Home): Promise<Whereabouts> {
  const base = frameOrigin(page, served);
  if (base !== undefined && (await answers(base))) return { base };
  if (isLocal(page))
    return {
      missing: () =>
        told(
          `Adroit's server on ${home.machine} serves nothing to show a web page in: its port was taken when it started.`,
        ),
    };
  let access: SitesAccess;
  try {
    access = await sitesAccess(home.ask);
  } catch (error) {
    return { missing: () => told(error instanceof Error ? error.message : String(error)) };
  }
  const other = access.given ?? access.address;
  if (access.on && other && other !== base && (await answers(other))) return { base: other };
  return { missing: (again) => setup(access, home, again) };
}

/** How long an address may take to answer, the first time until Tailscale has a certificate for it. */
const ANSWERS_MS = 75_000;

async function answers(base: string): Promise<boolean> {
  const signal = AbortSignal.timeout(ANSWERS_MS);
  return fetch(`${base}${FRAME_PATH}frame.js`, { cache: "no-store", signal }).then(
    (answer) => answer.ok,
    () => false,
  );
}

const told = (text: string) =>
  element("div", { className: "web-page-setup" }, element("p", {}, text));

/** Says how a browser on another device comes to show web pages, and turns that on. */
function setup(first: SitesAccess, home: Home, again: () => void): HTMLElement {
  const { machine } = home;
  const body = element("div", { className: "web-page-setup", role: "status" });
  const retry = () => {
    const button = element("button", { type: "button", className: "button" }, "Try again");
    button.addEventListener("click", again);
    return button;
  };
  const settings = (text: string) => element("a", { href: home.settings }, text);
  const show = ({ on, address, given, advice }: SitesAccess) => {
    if (given) {
      body.replaceChildren(
        element(
          "p",
          {},
          `Web pages are to be shown at ${given}, as the settings of ${machine} say, and nothing of Adroit's answers this device there.`,
        ),
        element("p", {}, "Check that address and its HTTPS proxy, or ", settings("change it"), "."),
        retry(),
      );
      return;
    }
    if (on) {
      body.replaceChildren(
        element(
          "p",
          {},
          `Web pages are turned on for browsers on other devices, and ${address} does not answer this one yet. The first time can take a minute. This device has to be connected to the same Tailscale network as ${machine}, and the access rules of that network have to let it reach the port.`,
        ),
        ...(advice ? [advised(advice)] : []),
        retry(),
      );
      return;
    }
    const turn = element(
      "button",
      { type: "button", className: "button primary" },
      "Turn on for browsers on other devices",
    );
    const said = element("p", { className: "web-page-setup-wrong" });
    turn.addEventListener("click", () => {
      turn.disabled = true;
      turn.textContent = "Turning on…";
      said.textContent = "";
      sitesAccess(home.ask, true).then(
        (now) => {
          if (now.on && !now.given) again();
          else show(now);
        },
        (error: unknown) => {
          turn.disabled = false;
          turn.textContent = "Turn on for browsers on other devices";
          said.textContent = error instanceof Error ? error.message : String(error);
        },
      );
    });
    body.replaceChildren(
      element(
        "p",
        {},
        `To show a web page in a browser on another device than ${machine}, this has to be turned on once.`,
      ),
      element("p", {}, `${ACCESS_WHY} ${accessOpens(machine)}`),
      ...(advice ? [advised(advice)] : []),
      turn,
      said,
      element(
        "p",
        {},
        "It can be turned off, or another HTTPS proxy's address given, in the ",
        settings(`settings of ${machine}`),
        ". The desktop app needs none of this.",
      ),
    );
  };
  show(first);
  return body;
}
