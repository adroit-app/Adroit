// How a session stands, as the overview says it first: what it is at, for how
// long, what it does or waits for, and where it works.

import { formatElapsed } from "@adroit-app/chat-core";
import { plainWords } from "./asked-prompts.ts";
import type { Digest, Waiting } from "./digest.ts";
import { agentLabel, isTended, type Session } from "./sessions.ts";
import { type SessionState, sessionState } from "./tree-rows.ts";
import { formatWhen } from "./when.ts";

export interface StatusFact {
  key: string;
  value: string;
}

export interface SessionStatus {
  state: SessionState;
  label: string;
  /** Whether its last turn ended and has not been looked at. */
  unread: boolean;
  /** For how long it has been so, or since when. */
  since: string | null;
  /** The agent, and its model once it told it. */
  who: string;
  /** What it does, or what its last work came to. */
  says: string | null;
  /** Whether what it says is a question its answer ended by, which a prompt answers. */
  asked: boolean;
  /** Whether its parent is to answer it, though the user can as well. */
  tended: boolean;
  failed: boolean;
  /** What it waits on the user for. */
  waiting: Waiting | null;
  facts: StatusFact[];
}

/** What the page calls each state a session is in. */
export const STATES: Readonly<Record<SessionState, string>> = {
  wait: "Waiting on you",
  run: "Working",
  background: "Running in background",
  delegating: "Children working",
  idle: "Idle",
  sleep: "Sleeping",
  stopped: "Stopped",
  start: "Starting",
  done: "Completed",
  suspended: "Interrupted",
  fail: "Failed",
  moved: "Moved elsewhere",
};

/** `branches` are those the session's worktree is on. */
export function sessionStatus(
  session: Session,
  digest: Digest | undefined,
  branches: readonly string[],
  now: number,
): SessionStatus {
  const state = sessionState(session);
  const last = digest?.prompts.at(-1);
  const began = digest?.prompts.findLast((one) => one.startedAt !== null);
  const waiting = digest?.waiting ?? null;
  const tended = state === "wait" && isTended(session);
  const working = state === "run";
  // In its answer, not by a request that waits to be answered.
  const asked = state === "wait" && waiting === null && session.ending === "asked";
  const failed = last?.outcome === "failed" && last.failure !== null;
  const since = (): string | null => {
    if (state === "wait" && !asked)
      return waiting?.at == null ? null : formatElapsed(now - waiting.at);
    if (began?.startedAt == null) return null;
    if (working) return formatElapsed(now - began.startedAt);
    return began.took === null || began !== last
      ? null
      : `since ${formatWhen(began.startedAt + began.took, now)}`;
  };
  const says = (): string | null => {
    if (waiting !== null) return null;
    if (working) return digest?.doing ?? null;
    if (state === "start") return null;
    if (state === "wait") return asked ? lastLine(plainWords(last?.answer ?? "")) || null : null;
    if (failed) return last?.failure ?? null;
    const answer = last?.answer == null ? "" : firstLine(plainWords(last.answer));
    return answer === "" ? null : `Answered: ${answer}`;
  };
  return {
    state,
    label: tended ? "Waiting on its parent" : STATES[state],
    unread: session.unread === true,
    since: since(),
    who: [agentLabel(session.agent), digest?.model].filter(Boolean).join(" · "),
    says: says(),
    asked,
    tended,
    failed: failed && !working && waiting === null,
    waiting,
    facts: [
      ...(branches.length === 0 ? [] : [{ key: "Branch", value: branches.join(", ") }]),
      { key: "Folder", value: session.cwd },
      ...(session.worktree === session.workspace
        ? []
        : [{ key: "Workspace", value: session.workspace }]),
    ],
  };
}

function lastLine(text: string): string {
  return (
    text
      .split("\n")
      .findLast((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}

function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}
