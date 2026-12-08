// A session's overview in the details, as Adroit gives one: how it stands,
// its agent, when it started and where it works.

import type { DetailView } from "./details.ts";
import { element } from "./dom.ts";
import { agentLabel, type Session } from "./sessions.ts";
import { type SessionState, sessionState } from "./tree-rows.ts";

export interface Fact {
  key: string;
  value: string;
  /** The state the value says, drawn as a badge. */
  state?: SessionState;
  mono?: boolean;
}

const STATES: Readonly<Record<SessionState, string>> = {
  wait: "Waiting on you",
  run: "Working",
  idle: "Idle",
  sleep: "Sleeping",
  stopped: "Stopped",
  start: "Starting",
  done: "Completed, unread",
  suspended: "Interrupted",
  fail: "Failed",
  moved: "Moved elsewhere",
};

export function overviewFacts(session: Session): Fact[] {
  const state = sessionState(session);
  const facts: Fact[] = [
    { key: "State", value: STATES[state], state },
    { key: "Agent", value: agentLabel(session.agent) },
    { key: "Started", value: stamp(session.started) },
    { key: "Folder", value: session.cwd, mono: true },
  ];
  if (session.worktree !== session.workspace)
    facts.push(
      { key: "Worktree", value: session.worktree, mono: true },
      { key: "Workspace", value: session.workspace, mono: true },
    );
  return facts;
}

function stamp(at: number): string {
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export interface OverviewView extends DetailView {
  update(session: Session): void;
}

export function overviewView(session: Session): OverviewView {
  const facts = element("dl", { className: "details-facts" });
  const panel = element("div", { className: "details-overview" }, facts);
  const update = (now: Session) => {
    facts.replaceChildren(
      ...overviewFacts(now).flatMap((fact) => [
        element("dt", { className: "details-facts-key" }, fact.key),
        element(
          "dd",
          { className: `details-facts-value${fact.mono ? " mono" : ""}` },
          fact.state === undefined
            ? fact.value
            : element("span", { className: `state-badge ${fact.state}` }, fact.value),
        ),
      ]),
    );
  };
  update(session);
  return {
    element: panel,
    update,
    show() {
      panel.hidden = false;
    },
    hide() {
      panel.hidden = true;
    },
  };
}
