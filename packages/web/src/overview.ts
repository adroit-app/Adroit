// A session's overview in the details, as Adroit gives one: how it stands,
// its agent, when it started, where it works, and what its conversation holds.

import { type OpenImage, tokens } from "@adroit-app/chat-core";
import type { DetailView } from "./details.ts";
import type { Digest } from "./digest.ts";
import { element } from "./dom.ts";
import type { PanelComponent } from "./panel.ts";
import { type ProcessSource, processesSection } from "./processes.ts";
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
  background: "Running in background",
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

/** What an overview can show: the session's facts and processes, and what its conversation holds. */
export const OVERVIEW_PARTS = [
  "facts",
  "processes",
  "subagents",
  "background",
  "prompts",
  "links",
  "images",
] as const satisfies readonly PanelComponent[];

export type OverviewPart = (typeof OVERVIEW_PARTS)[number];

export function isOverviewPart(name: string): name is OverviewPart {
  return (OVERVIEW_PARTS as readonly string[]).includes(name);
}

/** Shows `image` on its own, beside the `images` it is listed with. */
export type OpenImages = (image: OpenImage, images: readonly OpenImage[]) => void;

type ListedPart = Exclude<OverviewPart, "facts" | "processes">;

/** Whether the overview lists the session's processes: only a running session has them. */
export function showsProcesses(session: Session): boolean {
  return session.running;
}

export function overviewView(
  session: Session,
  digest?: Digest,
  processes?: ProcessSource,
  placed: readonly OverviewPart[] = OVERVIEW_PARTS,
  openImage: OpenImages = () => {},
): OverviewView {
  const facts = element("dl", { className: "details-facts" });
  const running =
    processes && placed.includes("processes") ? processesSection(processes) : undefined;
  const slots = new Map<string, HTMLElement>(
    placed.map((name) => [
      name,
      name === "facts"
        ? facts
        : name === "processes"
          ? (running?.element ?? element("div", { hidden: true }))
          : element("div", { className: "details-lists" }),
    ]),
  );
  const panel = element("div", { className: "details-overview" }, ...slots.values());
  let shown = session;
  let read = digest;
  let open = false;
  // Reads the processes only while they are shown and the session runs.
  const placeProcesses = () => {
    if (running === undefined) return;
    const listed = showsProcesses(shown);
    running.element.hidden = !listed;
    if (open && listed) running.show();
    else running.hide();
  };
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
    const lists = read ? digestLists(read, openImage) : undefined;
    for (const [name, slot] of slots) {
      if (name === "facts" || name === "processes") continue;
      slot.replaceChildren(...(lists?.[name as ListedPart] ?? []));
    }
  };
  draw();
  placeProcesses();
  return {
    element: panel,
    update(now) {
      shown = now;
      draw();
      placeProcesses();
    },
    conversation(now) {
      read = now;
      draw();
    },
    show() {
      panel.hidden = false;
      open = true;
      placeProcesses();
    },
    hide() {
      panel.hidden = true;
      open = false;
      placeProcesses();
    },
  };
}

function digestLists(digest: Digest, openImage: OpenImages): Record<ListedPart, HTMLElement[]> {
  const images = digest.images
    .filter((image) => SHOWN_IMAGE.test(image.mimeType))
    .map(({ mimeType, data }): OpenImage => ({ mimeType, data, source: "message" }));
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
  return {
    subagents: list(
      "Subagents",
      digest.subagents.map((one) => line(one.title, one.title, one.working ? "working" : "")),
    ),
    background: list(
      "Background",
      digest.background.map((work) => line(work.title, `${work.kind}: ${work.title}`)),
    ),
    prompts: list(
      "Prompts",
      digest.prompts.map((prompt) => line(prompt.text.split("\n")[0] ?? "", prompt.text)),
    ),
    links: list(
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
    images: list(
      "Images",
      images.map((image, at) => {
        const open = element(
          "button",
          { type: "button", className: "details-list-open", ariaLabel: `Show image ${at + 1}` },
          element("img", {
            className: "details-list-thumb",
            src: `data:${image.mimeType};base64,${image.data}`,
            alt: "",
          }),
        );
        open.addEventListener("click", () => openImage(image, images));
        return element("li", { className: "details-list-image" }, open);
      }),
      "details-list-items images",
    ),
  };
}
