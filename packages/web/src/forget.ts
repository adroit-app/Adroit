// Deleting closed sessions: they leave the archive and their logs go, while
// their agents' own records stay for new sessions to resume.

import type { Asked } from "./machine-add.ts";
import type { SessionsReply } from "./sessions.ts";

export type AskSessions = (request: {
  op: "forget";
  id: string;
  more?: string[];
}) => Promise<SessionsReply>;

/** The most sessions one request deletes, so that a long archive shows it is going. */
const AT_ONCE = 500;

/** What the window asks before deleting the session called `name`. */
export function deleteSessionAsked(name: string): Asked {
  return {
    title: `Delete ${name}`,
    body: "Its log is deleted, and it can no longer be read or continued here. Its agent keeps the conversation, for a new session to resume.",
    go: "Delete",
    risk: "danger",
  };
}

/** What the window asks before deleting `count` closed sessions, which `which` says in words. */
export function deleteArchivedAsked(which: string, count: number): Asked {
  return {
    title: `Delete ${which}`,
    body:
      count === 1
        ? "1 session's log is deleted, and it can no longer be read or continued here. Its agent keeps the conversation, for a new session to resume."
        : `${count} sessions' logs are deleted, and they can no longer be read or continued here. Their agents keep the conversations, for new sessions to resume.`,
    go: "Delete",
    risk: "danger",
  };
}

/**
 * Deletes the sessions `ids`: every one that went, with those that went with
 * them, and why any did not, when its machine did not say it had.
 */
export async function deleteSessions(
  ask: AskSessions,
  ids: readonly string[],
): Promise<{ deleted: string[]; refused: string[] }> {
  const deleted: string[] = [];
  const refused: string[] = [];
  let rest = [...ids];
  for (let id = rest.shift(); id !== undefined; id = rest.shift()) {
    const more = rest.slice(0, AT_ONCE - 1);
    let reply: SessionsReply;
    try {
      reply = await ask({ op: "forget", id, ...(more.length > 0 ? { more } : {}) });
    } catch (error) {
      refused.push(error instanceof Error ? error.message : String(error));
      // The link is what failed, and would for each of the rest.
      break;
    }
    if (reply.op !== "forgotten") {
      refused.push(reply.op === "refused" ? reply.reason : `the machine answered ${reply.op}`);
      continue;
    }
    // One not deleted along is asked for by itself, which says why it is not.
    const gone = new Set([id, ...(reply.earlier ?? [])]);
    deleted.push(...gone);
    rest = rest.filter((one) => !gone.has(one));
  }
  return { deleted, refused };
}
