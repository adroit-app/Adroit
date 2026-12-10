// A session's overview in the details, as Adroit gives one: how it stands,
// its agent, when it started, where it works, and what its conversation holds.

import { tokens } from "@adroit-app/chat-core";
import type { DetailView } from "./details.ts";
import type { Digest } from "./digest.ts";
import { type ProcessSource, processesSection } from "./processes.ts";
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

export function conversationFacts(digest: Digest): Fact[] {
  const facts: Fact[] = [];
  if (digest.model !== null) facts.push({ key: "Model", value: digest.model });
  const context = digest.context;
  if (context !== null) {
    const used =
      context.size > 0
        ? `${Math.round(context.share * 100)}% of ${tokens(context.size)}`
        : `${tokens(context.used)} tokens`;
    facts.push({
      key: "Context",
      value: context.cost === null ? used : `${used} · ${context.cost}`,
    });
  }
  if (digest.waiting !== null) facts.push({ key: "Waiting for", value: digest.waiting });
  return facts;
}

function stamp(at: number): string {
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export interface OverviewView extends DetailView {
  update(session: Session): void;
  /** Says what the conversation holds, as the Chat last read it. */
  conversation(digest: Digest): void;
}

// Only formats a browser draws without running anything.
const SHOWN_IMAGE = /^image\/(png|jpeg|gif|webp)$/;

export function overviewView(
  session: Session,
  digest?: Digest,
  processes?: ProcessSource,
): OverviewView {
  const facts = element("dl", { className: "details-facts" });
  const lists = element("div", { className: "details-lists" });
  const running = processes ? processesSection(processes) : undefined;
  const panel = element(
    "div",
    { className: "details-overview" },
    facts,
    ...(running ? [running.element] : []),
    lists,
  );
  let shown = session;
  let read = digest;
  const draw = () => {
    facts.replaceChildren(
      ...[...overviewFacts(shown), ...(read ? conversationFacts(read) : [])].flatMap((fact) => [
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
    lists.replaceChildren(...(read ? digestLists(read) : []));
  };
  draw();
  return {
    element: panel,
    update(now) {
      shown = now;
      draw();
    },
    conversation(now) {
      read = now;
      draw();
    },
    show() {
      panel.hidden = false;
      running?.show();
    },
    hide() {
      panel.hidden = true;
      running?.hide();
    },
  };
}

function digestLists(digest: Digest): HTMLElement[] {
  const list = (title: string, items: HTMLElement[], className = "details-list-items") =>
    items.length === 0
      ? []
      : [
          element(
            "section",
            { className: "details-list" },
            element("h3", { className: "details-list-title" }, `${title} (${items.length})`),
            element("ul", { className }, ...items),
          ),
        ];
  const line = (text: string, title = text, className = "") =>
    element("li", { className: `details-list-item ${className}`.trim(), title }, text);
  return [
    ...list(
      "Subagents",
      digest.subagents.map((one) => line(one.title, one.title, one.working ? "working" : "")),
    ),
    ...list(
      "Background",
      digest.background.map((work) => line(work.title, `${work.kind}: ${work.title}`)),
    ),
    ...list(
      "Prompts",
      digest.prompts.map((prompt) => line(prompt.text.split("\n")[0] ?? "", prompt.text)),
    ),
    ...list(
      "Links",
      digest.links.map((link) =>
        element(
          "li",
          { className: "details-list-item" },
          element(
            "a",
            { href: link, target: "_blank", rel: "noopener noreferrer", title: link },
            link,
          ),
        ),
      ),
    ),
    ...list(
      "Images",
      digest.images
        .filter((image) => SHOWN_IMAGE.test(image.mimeType))
        .map((image) =>
          element(
            "li",
            { className: "details-list-image" },
            element("img", {
              className: "details-list-thumb",
              src: `data:${image.mimeType};base64,${image.data}`,
              alt: "",
            }),
          ),
        ),
      "details-list-items images",
    ),
  ];
}
