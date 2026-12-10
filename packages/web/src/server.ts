// The `server` stream: which program the machine runs, and restarting it.

export type ServerReply =
  | { op: "about"; version: string; service: boolean }
  | { op: "restarting" }
  | { op: "refused"; reason: string };

export type AskServer = (request: { op: "about" } | { op: "restart" }) => Promise<ServerReply>;

export function serverStanding(about: Extract<ServerReply, { op: "about" }>): {
  label: string;
  restart: boolean;
} {
  const label = `adroit-next ${about.version}`;
  return about.service
    ? { label, restart: true }
    : { label: `${label} (in a terminal)`, restart: false };
}

/** Restarts the server; the reason it refused, if it did. */
export async function restartServer(ask: AskServer): Promise<string | undefined> {
  let reply: ServerReply;
  try {
    reply = await ask({ op: "restart" });
  } catch {
    // The server ends as it answers, and may take the link with it first.
    return undefined;
  }
  return reply.op === "refused" ? reply.reason : undefined;
}
