// The tree in the sidebar, as Adroit's: a filter and the tools over the
// machine's heading, its workspaces, their sessions and worktrees, and the
// sessions waiting on the user below.

import { element } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import type { Session } from "./sessions.ts";
import { glyph } from "./shell.ts";
import { baseName, sessionState, type TreeRow, treeRows, when } from "./tree-rows.ts";

export interface Sidebar {
  element: HTMLElement;
  /** Draws `sessions`, the one `shown` marked as the one the content shows. */
  update(sessions: readonly Session[], shown: string | undefined): void;
}

/** Each depth of the tree steps in this far. */
const STEP = 14;

/** Where a session starts in `cwd`, or wherever the user chooses with none. */
export function newSessionHref(cwd?: string): string {
  return cwd === undefined ? "#/new" : `#/new/${encodeURIComponent(cwd)}`;
}

export function sidebar(
  now: () => number = Date.now,
  openSettings?: () => void,
  machine = "This computer",
): Sidebar {
  const input = element("input", {
    type: "search",
    className: "filter-field-input",
    placeholder: "Filter",
    spellcheck: false,
  });
  const field = element(
    "label",
    {
      className: "filter-field",
      title: "Narrow the list by name; Esc clears it",
    },
    element("span", { className: "filter-field-funnel" }, icon("filter", 13)),
    input,
  );
  const tools = element(
    "span",
    { className: "sidebar-tools" },
    element(
      "a",
      { className: "sidebar-tool", href: newSessionHref(), title: "Start a session" },
      icon("plus", 15),
    ),
  );
  if (openSettings) {
    const gear = element(
      "button",
      { className: "sidebar-tool", type: "button", title: "Extension settings" },
      icon("settings", 15),
    );
    gear.addEventListener("click", openSettings);
    tools.append(gear);
  }
  const bar = element("div", { className: "sidebar-bar" }, field, tools);
  const rows = element("nav", { className: "list-rows", ariaLabel: "Sessions" });
  const inbox = element("div", { className: "sidebar-waiting" });
  const panel = element("div", { className: "sidebar-content" }, bar, rows, inbox);
  const turned = new Set<string>();
  let sessions: readonly Session[] = [];
  let shown: string | undefined;
  const draw = () => {
    const made = treeRows(sessions, { machine, filter: input.value, turned }).map((row) =>
      drawRow(row, row.kind === "session" && row.id === shown, now(), turn),
    );
    if (sessions.length === 0 || made.length === 1)
      made.push(
        element(
          "div",
          { className: "list-row dim vacant-note" },
          sessions.length === 0 ? "No sessions yet" : "No session matches",
        ),
      );
    // Every row is drawn afresh, so the one with the focus is found again by its key.
    const active = document.activeElement;
    const focused =
      active instanceof HTMLElement && rows.contains(active) ? active.dataset.key : undefined;
    rows.replaceChildren(...made);
    if (focused !== undefined)
      rows.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
    inbox.replaceChildren(...waiting(sessions, shown));
  };
  const turn = (key: string) => {
    if (!turned.delete(key)) turned.add(key);
    draw();
  };
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    input.value = "";
    draw();
  });
  input.addEventListener("focus", () => field.classList.add("on"));
  input.addEventListener("blur", () => field.classList.remove("on"));
  return {
    element: panel,
    update(listed, current) {
      sessions = listed;
      shown = current;
      draw();
    },
  };
}

function drawRow(
  row: TreeRow,
  shown: boolean,
  now: number,
  turn: (key: string) => void,
): HTMLElement {
  if (row.kind === "session") {
    const link = element(
      "a",
      {
        className: `list-row session${shown ? " shown" : ""}`,
        href: `#/session/${encodeURIComponent(row.id)}`,
        title: row.id,
      },
      glyph(row.state, 13),
      element("span", { className: "list-row-name" }, row.name),
      element("span", { className: "list-row-meta" }, when(row.started, now)),
      element("span", { className: "agent-badge" }, row.agent),
    );
    indent(link, row.depth);
    link.dataset.key = `session:${row.id}`;
    if (shown) link.ariaCurrent = "page";
    return link;
  }
  const drawn = element("div", { className: "list-row", role: "button", tabIndex: 0 });
  drawn.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("a")) return;
    turn(row.key);
  });
  drawn.addEventListener("keydown", (event) => {
    if (event.target !== drawn) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      turn(row.key);
    }
  });
  drawn.ariaExpanded = String(row.open);
  drawn.dataset.key = row.key;
  indent(drawn, row.depth);
  const chevron = () => mark(row.open ? "chevron-down" : "chevron-right", 13);
  switch (row.kind) {
    case "environment":
      drawn.classList.add("environment");
      drawn.append(
        chevron(),
        element("span", { className: "standing-dot ok", title: "Linked" }),
        element("span", { className: "kind-mark" }, icon("device-desktop", 14)),
        element("span", { className: "list-row-name" }, row.name),
      );
      if (!row.open && row.waiting > 0)
        drawn.append(element("span", { className: "waiting-count" }, String(row.waiting)));
      drawn.append(start(undefined, "Start work here"));
      break;
    case "workspace":
      drawn.classList.add("head");
      drawn.title = row.path;
      drawn.append(
        mark(row.open ? "folder-open" : "folder", 14),
        element("span", { className: "list-row-name" }, row.name),
        start(row.path, "Start a session here"),
      );
      break;
    case "group":
      drawn.classList.add("group");
      drawn.append(chevron(), element("span", { className: "list-row-name" }, row.name));
      if (row.count > 0)
        drawn.append(element("span", { className: "list-row-meta" }, String(row.count)));
      break;
    case "worktree":
      drawn.classList.add("dim", "mono");
      drawn.classList.toggle("vacant", row.vacant);
      drawn.title = row.path;
      drawn.append(
        chevron(),
        mark("git-branch", 14),
        element("span", { className: "list-row-name" }, row.name),
        start(row.path, "Start a session here"),
      );
      break;
  }
  return drawn;
}

function indent(row: HTMLElement, depth: number): void {
  row.style.paddingLeft = `${8 + depth * STEP}px`;
  row.dataset.depth = String(depth);
}

function mark(name: IconName, size: number): HTMLElement {
  return element("span", { className: "place-mark" }, icon(name, size));
}

function start(cwd: string | undefined, title: string): HTMLElement {
  return element(
    "a",
    { className: "icon-button list-row-start", href: newSessionHref(cwd), title },
    icon("plus", 13),
  );
}

/** The sessions waiting on the user, under a heading of their own; none, nothing. */
function waiting(sessions: readonly Session[], shown: string | undefined): HTMLElement[] {
  const waits = sessions.filter((session) => sessionState(session) === "wait");
  if (waits.length === 0) return [];
  return [
    element("div", { className: "sidebar-divider" }),
    element("div", { className: "sidebar-title" }, "Waiting on you"),
    element(
      "nav",
      { className: "list-rows sidebar-inbox", ariaLabel: "Waiting on you" },
      ...waits.map((session) =>
        element(
          "a",
          {
            className: `list-row session${session.id === shown ? " shown" : ""}`,
            href: `#/session/${encodeURIComponent(session.id)}`,
          },
          glyph("wait", 13),
          element(
            "span",
            { className: "sidebar-inbox-text" },
            element("span", { className: "list-row-name" }, baseName(session.workspace)),
            element("span", { className: "sidebar-inbox-sub" }, session.cwd),
          ),
        ),
      ),
    ),
  ];
}
