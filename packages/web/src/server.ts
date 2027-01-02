// The `server` stream: which program the machine runs, and restarting it or
// its terminal host.

import type { Asked } from "./machine-add.ts";
import type { SitesAccess } from "./site/access.ts";
import type { Served } from "./site/setup.ts";

export type ServerReply =
  | { op: "about"; version: string; service: boolean; built?: number; replaced?: boolean }
  | { op: "restarting" }
  | { op: "terminal_host_restarted" }
  | ({ op: "sites" } & Served)
  | ({ op: "sites_access" } & SitesAccess)
  | { op: "refused"; reason: string };

export type AskServer = (
  request:
    | { op: "about" }
    | { op: "restart" }
    | { op: "restart_terminal_host" }
    | { op: "sites_access" }
    | { op: "set_sites_access"; on: boolean },
) => Promise<ServerReply>;

/** What a machine restarts: its server, or the terminal host its terminals run in. */
export type Restarted = "server" | "terminal_host";

/** The program the server runs, as the window names it. */
export function serverStanding(about: Extract<ServerReply, { op: "about" }>): string {
  const label = `Adroit ${about.version}`;
  return about.service ? label : `${label} (in a terminal)`;
}

/** Restarts the server; why not, when it did not say it would. */
export async function restartServer(ask: AskServer): Promise<string | undefined> {
  return answered(ask, { op: "restart" }, "restarting");
}

/** Restarts the terminal host; why not, when it did not say it had. */
export async function restartTerminalHost(ask: AskServer): Promise<string | undefined> {
  return answered(ask, { op: "restart_terminal_host" }, "terminal_host_restarted");
}

async function answered(
  ask: AskServer,
  request: Parameters<AskServer>[0],
  done: ServerReply["op"],
): Promise<string | undefined> {
  let reply: ServerReply;
  try {
    reply = await ask(request);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  if (reply.op === done) return undefined;
  return reply.op === "refused" ? reply.reason : `the machine answered ${reply.op}`;
}

/** What the window asks before restarting `what` on the machine called `machine`. */
export function restartAsked(what: Restarted, machine: string): Asked {
  return what === "server"
    ? {
        title: `Restart the server of ${machine}`,
        body: "It starts again on the program installed now. Sessions and terminals go on, and windows link again.",
        go: "Restart",
        risk: "caution",
      }
    : {
        title: `Restart the terminal host of ${machine}`,
        body: "Every terminal there ends, with what runs in it. Sessions go on.",
        go: "Restart",
        risk: "danger",
      };
}

/**
 * What the window says once `machine` answered, `refused` saying why it did not
 * restart `what`. A server that will restart has no result yet to say.
 */
export function restartTold(
  what: Restarted,
  machine: string,
  refused?: string,
): string | undefined {
  const named = what === "server" ? "server" : "terminal host";
  if (refused !== undefined) return `The ${named} of ${machine} was not restarted: ${refused}`;
  return what === "server" ? undefined : `The terminal host of ${machine} restarted`;
}

/**
 * What a window built at `page` says of `machine`'s server answering
 * `about`, when that server was built before it. Builds without a stamp,
 * such as those `cargo` and `vite` make on their own, are never compared.
 * A restart alone helps only where another program is installed since.
 */
export function serverBehind(
  page: number | undefined,
  about: Extract<ServerReply, { op: "about" }>,
  machine: string,
): string | undefined {
  if (page === undefined || about.built === undefined || about.built >= page) return undefined;
  const older = `The server of ${machine} runs an older build than this window.`;
  switch (about.replaced) {
    case true:
      return `${older} Restart it to run the one installed now.`;
    case false:
      return `${older} Update Adroit on ${machine}, then restart it.`;
    // A server from before it told, or one whose program is being replaced.
    case undefined:
      return `${older} Restart it, after updating Adroit on ${machine} if that is older too.`;
  }
}
