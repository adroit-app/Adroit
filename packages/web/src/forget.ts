// Forgetting a stopped or sleeping session: it leaves the tree and its log goes, while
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

/** What the window asks before forgetting the `count` closed sessions in the folder called `name`. */
export function forgetClosedAsked(name: string, count: number): Asked {
  return {
    title: `Forget closed sessions in ${name}`,
    body:
      count === 1
        ? "1 session leaves the tree and its log is deleted. Its agent keeps the conversation, for a new session to resume."
        : `${count} sessions leave the tree and their logs are deleted. Their agents keep the conversations, for new sessions to resume.`,
    go: "Forget",
    risk: "danger",
  };
}

/** Forgets each session of `ids`; every one that went, and why any did not. */
export async function forgetSessions(
  ask: AskSessions,
  ids: readonly string[],
): Promise<{ forgotten: string[]; refused: string[] }> {
  const forgotten: string[] = [];
  const refused: string[] = [];
  // One at a time: for each, the machine asks every session's host how it stands.
  for (const id of ids) {
    const answer = await forgetSession(ask, id);
    if ("refused" in answer) refused.push(answer.refused);
    else forgotten.push(...answer.forgotten);
  }
  return { forgotten, refused };
}
