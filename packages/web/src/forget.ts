// Forgetting a stopped session: it leaves the tree and its log goes, while
// its agent's own record stays for a new session to resume.

import type { Asked } from "./machine-add.ts";
import type { SessionsReply } from "./sessions.ts";

export type AskSessions = (request: { op: "forget"; id: string }) => Promise<SessionsReply>;

/** What the window asks before forgetting the session called `name`. */
export function forgetAsked(name: string): Asked {
  return {
    title: `Forget ${name}`,
    body: "It leaves the tree and its log is deleted. Its agent keeps the conversation, for a new session to resume.",
    go: "Forget",
    risk: "danger",
  };
}

/**
 * Forgets the session `id`: every session that went with it, or why none did,
 * when its machine did not say it had.
 */
export async function forgetSession(
  ask: AskSessions,
  id: string,
): Promise<{ forgotten: string[] } | { refused: string }> {
  let reply: SessionsReply;
  try {
    reply = await ask({ op: "forget", id });
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }
  if (reply.op === "forgotten") return { forgotten: [id, ...(reply.earlier ?? [])] };
  return { refused: reply.op === "refused" ? reply.reason : `the machine answered ${reply.op}` };
}
