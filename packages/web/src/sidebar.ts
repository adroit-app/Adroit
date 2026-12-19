// The tree in the sidebar, as Adroit's: a filter and the tools over the
// machine's heading, its workspaces, their sessions and worktrees, and the
// sessions waiting on the user below.

import { element } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import { keysOf } from "./keys.ts";
import type { Held } from "./row-menu.ts";
import type { Session, WorkedFolder } from "./sessions.ts";
import { glyph, shownKey } from "./shell.ts";
import type { Terminal } from "./terminals.ts";
import { baseName, sessionState, type TreeRow, treeRows, when } from "./tree-rows.ts";

export interface Sidebar {
  element: HTMLElement;
  /** Draws `sessions`, the one `shown` marked as the one the content shows. */
  update(
    sessions: readonly Session[],
    shown: string | undefined,
    terminals?: readonly Terminal[],
    shownTerminal?: string,
    folders?: readonly WorkedFolder[],
  ): void;
  error(reason?: string): void;
  /** Says whether the machine is linked; why not, when it is not. */
  linked(reason?: string): void;
  /** Heads it anew. */
  headed(heading: Heading): void;
}

/** What heads the part of the tree one environment has. */
export interface Heading {
  name: string;
  /** Its machine's name, where `name` is not that. */
  machine?: string;
  /** What the environment is to its machine. */
  environment?: Held;
}

/** Where a row opens: in place of the view shown, or in a tab of its own. */
export type OpenWhere = "here" | "tab";

/** What a machine's part of the tree does besides drawing it. */
export interface SidebarMachine {
  /** The page's place `hash` as a place on this machine. */
  at(hash: string): string;
  /** Opens the row leading to the page's place `hash`. */
  open?(hash: string, where: OpenWhere): void;
  /** Asks to rename it, for a machine the window added. */
  rename?(): void;
  /** Asks to remove it, for a machine the window added. */
  remove?(): void;
  /** Takes the workspace `path`, which nothing is in any more, out of the tree. */
  hideFolder?(path: string): void;
}

/** Opens a terminal, from the conversation `session` names when there is one. */
export type OpenTerminal = (
  cwd: string | null,
  command: string[],
  session?: string,
) => Promise<void>;

/** Each depth of the tree steps in this far. */
const STEP = 14;

/** Where a session starts in `cwd`, or wherever the user chooses with none. */
export function newSessionHref(cwd?: string): string {
  return cwd === undefined ? "#/new" : `#/new/${encodeURIComponent(cwd)}`;
}

export function sidebar(
  now: () => number = Date.now,
  heading: Heading = { name: "This computer" },
  openTerminal?: OpenTerminal,
  pick?: () => void,
  draft?: () => void,
  place: SidebarMachine = { at: (hash) => hash },
): Sidebar {
  const at = place.at;
  let headed = heading;
  let standing: string | undefined;
  const error = element("p", { className: "sidebar-error", role: "alert" });
  error.hidden = true;
  const listError = element("p", { className: "sidebar-error", role: "alert" });
  listError.hidden = true;
  const open: OpenTerminal | undefined =
    openTerminal &&
    (async (cwd, command, session) => {
      error.hidden = true;
      try {
        await openTerminal(cwd, command, session);
      } catch (reason) {
        error.textContent = reason instanceof Error ? reason.message : String(reason);
        error.hidden = false;
      }
    });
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
      { className: "sidebar-tool", href: at(newSessionHref()), title: "Start a session" },
      icon("plus", 15),
    ),
  );
  const bar = element("div", { className: "sidebar-bar" }, field, tools);
  if (open) tools.prepend(terminalStart(null, [], "Open shell", open));
  if (pick) {
    const search = element(
      "button",
      {
        type: "button",
        className: "sidebar-tool",
        title: "Find a session or folder",
        ariaLabel: "Find a session or folder",
      },
      icon("search", 15),
    );
    search.addEventListener("click", pick);
    tools.prepend(search);
  }
  const rows = element("nav", { className: "list-rows", ariaLabel: "Sessions" });
  const inbox = element("div", { className: "sidebar-waiting" });
  const panel = element(
    "div",
    { className: "sidebar-content" },
    bar,
    error,
    listError,
    rows,
    inbox,
  );
  const rowAt = (event: Event) =>
    event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[data-key]") : null;
  // A press with Shift selects the text up to it, and the click still opens the row.
  panel.addEventListener("mousedown", (event) => {
    if (event.shiftKey && rowAt(event)) event.preventDefault();
  });
  panel.addEventListener("click", (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey) return;
    const row = rowAt(event);
    if (row && place.open) {
      event.preventDefault();
      place.open(row.hash, event.shiftKey ? "tab" : "here");
      return;
    }
    if (!draft || event.shiftKey) return;
    const anchor = event.target instanceof Element ? event.target.closest("a") : null;
    if (anchor?.getAttribute("href") !== at(newSessionHref())) return;
    event.preventDefault();
    draft();
  });
  const turned = new Set<string>();
  let sessions: readonly Session[] = [];
  let shown: string | undefined;
  let terminals: readonly Terminal[] = [];
  let shownTerminal: string | undefined;
  let folders: readonly WorkedFolder[] = [];
  const draw = () => {
    const listed = treeRows(sessions, {
      machine: headed.name,
      filter: input.value,
      turned,
      terminals,
      folders,
    });
    const folded = listed[0]?.kind === "environment" && !listed[0].open;
    const made = listed.map((row) =>
      drawRow(
        { at, standing, place, headed },
        row,
        (row.kind === "session" && row.id === shown) ||
          (row.kind === "terminal" && row.id === shownTerminal),
        now(),
        turn,
        open,
      ),
    );
    if (!folded && made.length === 1)
      made.push(
        element(
          "div",
          { className: "list-row dim vacant-note" },
          sessions.length === 0 && terminals.length === 0 && folders.length === 0
            ? "No work yet"
            : "No work matches",
        ),
      );
    // Every row is drawn afresh, so the one with the focus is found again by its key.
    const active = document.activeElement;
    const focusedIn = active instanceof HTMLElement && inbox.contains(active) ? inbox : rows;
    const focused =
      active instanceof HTMLElement && panel.contains(active) ? active.dataset.key : undefined;
    rows.replaceChildren(...made);
    inbox.replaceChildren(...waiting(sessions, shown, at));
    if (focused !== undefined)
      focusedIn.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus();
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
    error(reason) {
      listError.textContent = reason ?? "";
      listError.hidden = !reason;
    },
    linked(reason) {
      standing = reason;
      draw();
    },
    headed(next) {
      headed = next;
      draw();
    },
    update(listed, current, listedTerminals = [], currentTerminal, worked = []) {
      sessions = listed;
      shown = current;
      terminals = listedTerminals;
      shownTerminal = currentTerminal;
      folders = worked;
      draw();
    },
  };
}

function drawRow(
  {
    at,
    standing,
    place,
    headed,
  }: { at(hash: string): string; standing?: string; place: SidebarMachine; headed: Heading },
  row: TreeRow,
  shown: boolean,
  now: number,
  turn: (key: string) => void,
  openTerminal?: OpenTerminal,
): HTMLElement {
  if (row.kind === "terminal") {
    const link = element(
      "a",
      {
        className: `list-row terminal${shown ? " shown" : ""}`,
        href: at(`#/terminal/${encodeURIComponent(row.id)}`),
        title: row.cwd ?? row.id,
      },
      icon("terminal", 13),
      element("span", { className: "list-row-name" }, row.name),
      ...(!row.running ? [element("span", { className: "list-row-meta" }, "Ended")] : []),
    );
    indent(link, row.depth);
    link.dataset.key = `terminal:${row.id}`;
    link.dataset.kind = "terminal";
    if (row.session !== undefined) link.dataset.conversation = row.session;
    if (row.cwd !== null) link.dataset.start = at(newSessionHref(row.cwd));
    if (shown) link.ariaCurrent = "page";
    return link;
  }
  if (row.kind === "session") {
    const link = element(
      "a",
      {
        className: `list-row session${shown ? " shown" : ""}`,
        href: at(`#/session/${encodeURIComponent(row.id)}`),
        title: row.id,
      },
      glyph(row.state, 13),
      ...(row.code ? [element("span", { className: "session-code" }, row.code)] : []),
      element("span", { className: "list-row-name" }, row.name),
      element("span", { className: "list-row-meta" }, when(row.started, now)),
      element("span", { className: "agent-badge" }, row.agent),
    );
    indent(link, row.depth);
    link.dataset.key = `session:${row.id}`;
    link.dataset.kind = "session";
    if (row.code !== undefined) link.dataset.conversation = row.code;
    if (row.ended) link.dataset.ended = "";
    if (row.startIn !== undefined) link.dataset.start = at(newSessionHref(row.startIn));
    if (shown) link.ariaCurrent = "page";
    return link;
  }
  const drawn = element("div", { className: "list-row", role: "button", tabIndex: 0 });
  drawn.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("a, button")) return;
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
  drawn.dataset.kind = row.kind;
  indent(drawn, row.depth);
  const chevron = () => mark(row.open ? "chevron-down" : "chevron-right", 13);
  switch (row.kind) {
    case "environment":
      drawn.classList.add("environment");
      if (headed.environment) drawn.dataset.environment = headed.environment;
      drawn.append(
        chevron(),
        element("span", {
          className: `standing-dot ${standing === undefined ? "ok" : "off"}`,
          title: standing === undefined ? "Linked" : `Not linked: ${standing}`,
        }),
        element("span", { className: "kind-mark" }, icon("device-desktop", 14)),
        element("span", { className: "list-row-name" }, row.name),
        ...(headed.machine === undefined
          ? []
          : [element("span", { className: "list-row-meta" }, headed.machine)]),
      );
      if (!row.open && row.waiting > 0)
        drawn.append(element("span", { className: "waiting-count" }, String(row.waiting)));
      drawn.append(start(at, undefined, "Start work here"));
      if (place.rename) drawn.append(action("pencil", "Rename this machine", place.rename));
      if (place.remove) drawn.append(action("x", "Remove this machine", place.remove));
      break;
    case "workspace":
      drawn.classList.add("head");
      drawn.title = row.path;
      drawn.append(
        mark(row.open ? "folder-open" : "folder", 14),
        element("span", { className: "list-row-name" }, row.name),
        start(at, row.scratch ? undefined : row.path, "Start a session here"),
      );
      if (row.startTerminal !== undefined) {
        drawn.dataset.terminalCwd = row.startTerminal;
        drawn.append(...terminalStarts(row.startTerminal, openTerminal));
      }
      if (row.left && place.hideFolder) {
        const { hideFolder } = place;
        drawn.append(action("x", "Remove from the tree", () => hideFolder(row.path)));
      }
      break;
    case "group":
      drawn.classList.add("group");
      drawn.append(chevron(), element("span", { className: "list-row-name" }, row.name));
      if (row.count > 0)
        drawn.append(element("span", { className: "list-row-meta" }, String(row.count)));
      // A row of terminals in no known folder asks for one, as its buttons do.
      if (row.startTerminal === null) drawn.dataset.terminalChoose = "";
      else if (row.startTerminal !== undefined) drawn.dataset.terminalCwd = row.startTerminal;
      if (row.session !== undefined) drawn.dataset.conversation = row.session;
      if (openTerminal && row.startTerminal !== undefined)
        drawn.append(
          terminalStart(row.startTerminal, [], "Open shell here", openTerminal, row.session),
          terminalStart(row.startTerminal, ["nvim"], "Open Neovim here", openTerminal, row.session),
        );
      break;
    case "worktree":
      drawn.classList.add("dim", "mono");
      drawn.dataset.terminalCwd = row.path;
      drawn.classList.toggle("vacant", row.vacant);
      drawn.title = row.path;
      drawn.append(
        chevron(),
        mark(row.scratch ? "folder" : "git-branch", 14),
        element("span", { className: "list-row-name" }, row.name),
        start(at, row.path, "Start a session here"),
        ...terminalStarts(row.path, openTerminal),
      );
      break;
  }
  return drawn;
}

/** The buttons starting a terminal in a folder's row, which show where the pointer or the keys are. */
function terminalStarts(cwd: string, open: OpenTerminal | undefined): HTMLElement[] {
  if (!open) return [];
  const buttons = [
    terminalStart(cwd, [], "Open shell here", open),
    terminalStart(cwd, ["nvim"], "Open Neovim here", open),
  ];
  for (const button of buttons) button.classList.add("on-demand");
  return buttons;
}

function terminalStart(
  cwd: string | null,
  command: string[],
  title: string,
  open: OpenTerminal,
  session?: string,
): HTMLButtonElement {
  const button = element(
    "button",
    { type: "button", className: "icon-button list-row-start", title, ariaLabel: title },
    icon(command.length ? "code" : "terminal", 13),
  );
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await open(cwd, command, session);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function indent(row: HTMLElement, depth: number): void {
  row.style.paddingLeft = `${8 + depth * STEP}px`;
  row.dataset.depth = String(depth);
}

function mark(name: IconName, size: number): HTMLElement {
  return element("span", { className: "place-mark" }, icon(name, size));
}

function action(name: IconName, title: string, act: () => void): HTMLElement {
  const button = element(
    "button",
    { type: "button", className: "icon-button list-row-start", title, ariaLabel: title },
    icon(name, 13),
  );
  button.addEventListener("click", act);
  return button;
}

function start(at: (hash: string) => string, cwd: string | undefined, title: string): HTMLElement {
  return element(
    "a",
    { className: "icon-button list-row-start", href: at(newSessionHref(cwd)), title },
    icon("plus", 13),
  );
}

/** The sessions waiting on the user, under a heading of their own; none, nothing. */
function waiting(
  sessions: readonly Session[],
  shown: string | undefined,
  at: (hash: string) => string,
): HTMLElement[] {
  const waits = sessions.filter((session) => sessionState(session) === "wait");
  if (waits.length === 0) return [];
  return [
    element("div", { className: "sidebar-divider" }),
    element(
      "div",
      { className: "sidebar-title" },
      element("span", {}, "Waiting on you"),
      element(
        "span",
        { className: "sidebar-title-keys", title: "The previous and the next waiting" },
        ...(["waiting.prev", "waiting.next"] as const).flatMap((action) => {
          const keys = keysOf(action);
          return keys === undefined ? [] : [element("kbd", {}, shownKey(keys))];
        }),
      ),
    ),
    element(
      "nav",
      { className: "list-rows sidebar-inbox", ariaLabel: "Waiting on you" },
      ...waits.map((session) => {
        const link = element(
          "a",
          {
            className: `list-row session${session.id === shown ? " shown" : ""}`,
            href: at(`#/session/${encodeURIComponent(session.id)}`),
          },
          glyph("wait", 13),
          element(
            "span",
            { className: "sidebar-inbox-text" },
            element("span", { className: "list-row-name" }, baseName(session.workspace)),
            element("span", { className: "sidebar-inbox-sub" }, session.cwd),
          ),
        );
        link.dataset.key = `session:${session.id}`;
        return link;
      }),
    ),
  ];
}
