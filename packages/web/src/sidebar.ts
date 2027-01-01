// One environment's part of the tree in the sidebar: its heading, its workspaces, their sessions and worktrees, and the
// sessions that need the user below.

import { closesAny, closings } from "./close-all.ts";
import { askedWhere, element, holdOnly, type OpenWhere } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import { keysOf } from "./keys.ts";
import type { Held, RowAct } from "./row-menu.ts";
import { askRowMenu, offerActs } from "./row-menu-dom.ts";
import { isClosed, type Session, type WorkedFolder } from "./sessions.ts";
import { glyph, shownKey } from "./shell.ts";
import type { Terminal } from "./terminals.ts";
import { keepPlace, nearest, placeKept, sameAcross } from "./tree-place.ts";
import {
  baseName,
  type Closable,
  closable,
  type Headed,
  headingNote,
  type KnownWorktree,
  listRows,
  managerOf,
  needing,
  type Part,
  type Running,
  sessionName,
  sessionState,
  THIS_COMPUTER,
  type TreeOptions,
  type TreeRow,
  treeRows,
  type Under,
  type Where,
  when,
} from "./tree-rows.ts";
import type { TreeView } from "./tree-view.ts";
import type { Folders } from "./work.ts";

export interface Sidebar {
  element: HTMLElement;
  /** Its sessions that need the user, kept in sight below every environment's rows. */
  waiting: HTMLElement;
  /** Keeps only the work `words` find; empty keeps all. */
  filter(words: string): void;
  /** Hides the parts `hidden` of every workspace, and shows the rest. */
  hide(hidden: ReadonlySet<Part>): void;
  /** Shows the work as a tree, or the sessions as a list. */
  view(view: TreeView): void;
  /** Opens everything but the folders in the files, or folds every workspace. */
  fold(open: boolean): void;
  /** Opens the workspace at the path `workspace`. */
  unfold(workspace: string): void;
  /** What can be closed in the environment. */
  closable(): Closable;
  /** The closed sessions of the environment the filter finds, by id. */
  archived(): string[];
  /** Draws `sessions`, the one `shown` marked as the one the content shows. */
  update(
    sessions: readonly Session[],
    shown: string | undefined,
    terminals?: readonly Terminal[],
    shownTerminal?: string,
    folders?: readonly WorkedFolder[],
  ): void;
  /** Draws what the machine told of its folders. */
  places(places: Places): void;
  error(reason?: string): void;
  /** Says whether the machine is linked; why not, when it is not. */
  linked(reason?: string): void;
  /** Heads it anew. */
  headed(heading: Heading): void;
}

/** What a machine tells of its folders besides the work in them. */
export interface Places {
  /** Its scratch folder. */
  scratch?: string;
  /** The worktrees of each workspace, by its path. */
  worktrees?: ReadonlyMap<string, readonly KnownWorktree[]>;
  /** The folders the tree lists the files of, as they were read. */
  files?: Folders;
}

/** What heads the part of the tree one environment has. */
export interface Heading extends Headed {
  /** What the environment is to its machine. */
  environment?: Held;
}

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
  /** The machine's other environments the window lists, a workspace can be moved to, by key and name. */
  elsewhere?(): readonly { key: string; name: string }[];
  /** Puts the workspace `path` in the environment `to` instead of this one. */
  moveFolder?(path: string, to: string): void;
  /** Closes, after asking, what `closes` names in the folder called `name`. */
  closeAll?(name: string, closes: Closable): void;
  /** Deletes, after asking, the closed sessions `ids`, which `which` says in words. */
  deleteArchived?(which: string, ids: readonly string[]): void;
  /** Deletes, after asking, the worktree `path` called `name`, closing first what `closes` names in it. */
  deleteWorktree?(path: string, name: string, closes: Closable): void;
  /** Asks for a folder to add to the tree as a workspace. */
  addWorkspace?(): void;
  /** Opens the file `path` in `editor`, or the one the user takes by default, or shows it where it cannot be edited. */
  openFile?(path: string, where: OpenWhere, editor?: string): void;
  /** The editors a file may be opened in besides the one it opens in unasked, by id and name. */
  editors?(): readonly { id: string; name: string }[];
  /** Takes what the tree now lists: the folders whose files it shows, and the workspaces whose worktrees. */
  looks?(sight: { folders: string[]; worktrees: string[] }): void;
}

/** Each depth of the tree steps in this far. */
const STEP = 14;

/** Where a session starts in `cwd`, or wherever the user chooses with none. */
export function newSessionHref(cwd?: string): string {
  return cwd === undefined ? "#/new" : `#/new/${encodeURIComponent(cwd)}`;
}

/** Where the sessions the list shows opened are kept between pages of the environment. */
export interface KeptOpened {
  kept(): ReadonlySet<string>;
  keep(opened: ReadonlySet<string>): void;
}

/** The key under which what hangs under a session is turned open or folded in the list. */
function underKey(code: string): string {
  return `under:${code}`;
}

export function sidebar(
  now: () => number = Date.now,
  heading: Heading = { name: THIS_COMPUTER, seen: "here" },
  draft?: () => void,
  place: SidebarMachine = { at: (hash) => hash },
  opens?: KeptOpened,
): Sidebar {
  const at = place.at;
  let headed = heading;
  let standing: string | undefined;
  const listError = element("p", { className: "sidebar-error", role: "alert" });
  listError.hidden = true;
  const rows = element("nav", { className: "list-rows", ariaLabel: "Sessions" });
  const inbox = element("div", { className: "sidebar-waiting" });
  const panel = element("div", { className: "sidebar-content" }, listError, rows);
  const rowAt = (event: Event) =>
    event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[data-key]") : null;
  // A press with Shift selects the text up to it, and the click still opens the row.
  const pressed = (event: MouseEvent) => {
    if (event.shiftKey && rowAt(event)) event.preventDefault();
  };
  const clicked = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey) return;
    const row = rowAt(event);
    if (row && place.open) {
      event.preventDefault();
      place.open(row.hash, askedWhere(event));
      return;
    }
    if (!draft || event.shiftKey) return;
    const anchor = event.target instanceof Element ? event.target.closest("a") : null;
    if (anchor?.getAttribute("href") !== at(newSessionHref())) return;
    event.preventDefault();
    draft();
  };
  for (const part of [panel, inbox]) {
    part.addEventListener("mousedown", pressed);
    part.addEventListener("click", clicked);
    part.addEventListener("pointerdown", (event) => {
      if (event.button === 0) hold();
    });
  }
  // A browser gives no click for a row replaced between its press and its
  // release, so what changes meanwhile is drawn once the press is over.
  let held: AbortController | undefined;
  let stale = false;
  const hold = () => {
    held?.abort();
    const press = new AbortController();
    held = press;
    // The click comes right after the release, and needs the row still.
    const over = () =>
      setTimeout(() => {
        if (held !== press) return;
        press.abort();
        held = undefined;
        if (stale) paint();
      });
    for (const end of ["pointerup", "pointercancel"])
      addEventListener(end, over, { capture: true, signal: press.signal });
    // A window left during the press may never hear of its release.
    addEventListener("blur", over, { signal: press.signal });
  };
  const turned = new Map<string, boolean>(
    [...(opens?.kept() ?? [])].map((code) => [underKey(code), true]),
  );
  const narrowed = new Map<string, boolean>();
  const keepOpened = () => {
    if (!opens) return;
    const under = underKey("");
    opens.keep(
      new Set(
        [...turned].flatMap(([key, open]) =>
          open && key.startsWith(under) ? [key.slice(under.length)] : [],
        ),
      ),
    );
  };
  let unfolded = false;
  let sessions: readonly Session[] = [];
  let shown: string | undefined;
  let terminals: readonly Terminal[] = [];
  let shownTerminal: string | undefined;
  let folders: readonly WorkedFolder[] = [];
  let places: Places = {};
  let words = "";
  let hidden: ReadonlySet<Part> = new Set();
  let view: TreeView = "tree";
  const filtering = () => words.trim() !== "";
  const list = (as: Pick<TreeOptions, "turned" | "narrowed" | "unfolded">) =>
    (view === "list" ? listRows : treeRows)(sessions, {
      machine: headed.name,
      filter: words,
      now: now(),
      ...as,
      terminals,
      folders,
      hidden,
      ...places,
    });
  let sight = "";
  const look = (listed: readonly TreeRow[]) => {
    if (!place.looks) return;
    const folders = new Set<string>();
    const worktrees = new Set<string>();
    for (const row of listed) {
      if (row.kind === "group" && row.open && row.root !== undefined) folders.add(row.root);
      else if (row.kind === "file" && row.directory && row.open) folders.add(row.path);
      else if (row.kind === "workspace" && row.open && !row.scratch) worktrees.add(row.path);
    }
    const next = { folders: [...folders].sort(), worktrees: [...worktrees].sort() };
    if (JSON.stringify(next) === sight) return;
    sight = JSON.stringify(next);
    place.looks(next);
  };
  const draw = () => {
    if (held) stale = true;
    else paint();
  };
  /** The rows as last drawn, by key, each with all it was drawn from. */
  let drawn = new Map<string, { of: string; row: HTMLElement }>();
  let waits = "";
  const paint = () => {
    stale = false;
    const listed = list({ turned, narrowed, unfolded });
    const folded = listed[0]?.kind === "environment" && !listed[0].open;
    const every = {
      at,
      standing,
      place,
      headed,
      closable: closable(sessions, terminals),
      archive: listed.find((row) => row.kind === "archive")?.ids ?? [],
    };
    const time = now();
    const before = drawn;
    const order = [...drawn.keys()];
    drawn = new Map();
    /** The rows closed since: in the archive now, away from where they were. */
    const archived = new Set<string>();
    const made = listed.map((row) => {
      const current =
        (row.kind === "session" && row.id === shown) ||
        (row.kind === "terminal" && row.id === shownTerminal);
      const of = drawnFrom(every, row, current, time);
      const last = before.get(row.key);
      if (last && row.kind === "session" && row.stage === "closed")
        if (last.row.dataset.stage !== "closed") archived.add(row.key);
      before.delete(row.key);
      const one = last?.of === of ? last : { of, row: drawRow(every, row, current, time, turn) };
      drawn.set(row.key, one);
      return one.row;
    });
    look(listed);
    if (!folded && made.length === 1)
      made.push(
        element(
          "div",
          { className: "list-row dim vacant-note" },
          filtering() ? "No work matches" : "No work yet",
        ),
      );
    // A row that changed is drawn afresh, so the one with the focus is found again by its key.
    const active = document.activeElement;
    const focused =
      active instanceof HTMLElement && (panel.contains(active) || inbox.contains(active))
        ? active.closest<HTMLElement>("[data-key]")?.dataset.key
        : undefined;
    const inboxed = inbox.contains(active);
    const placed = placeKept();
    const placeInboxed = placed !== undefined && inbox.contains(placed);
    const kept = placeInboxed || (placed && rows.contains(placed)) ? placed.dataset.key : undefined;
    const current = rows.querySelector<HTMLElement>('[aria-current="page"]')?.dataset.key;
    holdOnly(rows, made);
    const needed = JSON.stringify(waitingFrom(sessions, shown));
    if (needed !== waits) {
      waits = needed;
      inbox.replaceChildren(...waiting(sessions, shown, at));
    }
    const near = (key: string) => {
      const stays = nearest(order, key, (one) => drawn.has(one) && !archived.has(one));
      return stays === undefined ? undefined : drawn.get(stays)?.row;
    };
    const again = (key: string, waited: boolean) =>
      (waited && inbox.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)) || near(key);
    if (focused === undefined && current !== undefined && !drawn.has(current))
      keepPlace(near(current));
    else if (kept !== undefined && !placed?.isConnected) keepPlace(again(kept, placeInboxed));
    if (focused !== undefined && document.activeElement !== active)
      again(focused, inboxed)?.focus();
  };
  const turn = (key: string, opened: boolean) => {
    (filtering() ? narrowed : turned).set(key, opened);
    if (!filtering()) keepOpened();
    paint();
  };
  return {
    element: panel,
    waiting: inbox,
    filter(next) {
      // Another filter shows everything it finds.
      if (next.trim() !== words.trim()) narrowed.clear();
      words = next;
      paint();
    },
    hide(next) {
      hidden = next;
      draw();
    },
    view(next) {
      if (next === view) return;
      const active = document.activeElement;
      const focused =
        active instanceof HTMLElement && rows.contains(active)
          ? active.closest<HTMLElement>("[data-key]")
          : null;
      const placed = placeKept();
      const from = focused ?? (placed && rows.contains(placed) ? placed : undefined);
      view = next;
      paint();
      // The keys stay on their row where both show it, as paint keeps them;
      // elsewhere they go to the same session, the parent it is folded under,
      // the session shown, or the environment.
      if (!from || (from.dataset.key !== undefined && drawn.has(from.dataset.key))) return;
      const at = (session: string) =>
        rows.querySelector<HTMLElement>(
          `[data-kind="session"][data-session="${CSS.escape(session)}"]`,
        );
      const session = sameAcross(
        from.dataset.session,
        (one) => at(one) !== null,
        (one) => managerOf(sessions, one)?.id,
      );
      const to =
        (session === undefined ? null : at(session)) ??
        rows.querySelector<HTMLElement>('[aria-current="page"]') ??
        rows.querySelector<HTMLElement>('[data-kind="environment"]');
      if (!to) return;
      keepPlace(to);
      if (focused) to.focus();
    },
    fold(opened) {
      const kept = filtering() ? narrowed : turned;
      if (opened) for (const [key, open] of kept) if (!open) kept.delete(key);
      if (!opened) {
        // One opened under a folded parent is not among the rows, and would come back open with it.
        for (const key of kept.keys()) if (key.startsWith(underKey(""))) kept.delete(key);
        for (const row of list({}))
          if (
            row.kind === "workspace" ||
            (row.kind === "archive" && !row.period) ||
            (row.kind === "group" && row.depth === 1)
          )
            kept.set(row.key, false);
          else if (row.kind === "session" && row.under && row.code !== undefined)
            kept.set(underKey(row.code), false);
      }
      if (!filtering()) {
        unfolded = opened;
        // Not from the rows: one with nothing under it yet, or with its part hidden, is opened too.
        if (opened)
          for (const one of sessions)
            if (one.code !== undefined && !isClosed(one)) kept.set(underKey(one.code), true);
        keepOpened();
      }
      paint();
    },
    unfold(workspace) {
      for (const kept of [turned, narrowed]) kept.set(`workspace:${workspace}`, true);
      draw();
    },
    closable: () => closable(sessions, terminals),
    archived: () => list({}).find((row) => row.kind === "archive")?.ids ?? [],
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
    places(told) {
      places = told;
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

/** What a row is drawn from besides itself. */
interface Around {
  at(hash: string): string;
  standing?: string | undefined;
  place: SidebarMachine;
  headed: Heading;
  closable: Closable;
  /** The closed sessions the tree lists, by id, the last closed first. */
  archive: readonly string[];
}

/** All `drawRow` draws `row` and its menu from: while it is the same, so is the row. */
function drawnFrom(around: Around, row: TreeRow, shown: boolean, now: number): string {
  const { place } = around;
  switch (row.kind) {
    case "session":
      return JSON.stringify([
        { ...row, at: when(row.at, now) },
        shown,
        row.stage === "closed" ? around.archive : [],
      ]);
    case "environment":
      return JSON.stringify([row, around.standing, around.headed, around.closable]);
    case "workspace":
      return JSON.stringify([row, place.elsewhere?.()]);
    case "archive":
      return JSON.stringify([row, around.archive]);
    case "file":
      return JSON.stringify([row, row.directory ? [] : place.editors?.()]);
    default:
      return JSON.stringify([row, shown]);
  }
}

function drawRow(
  { at, standing, place, headed, closable: every, archive }: Around,
  row: TreeRow,
  shown: boolean,
  now: number,
  turn: (key: string, opened: boolean) => void,
): HTMLElement {
  if (row.kind === "terminal") {
    const code =
      row.session !== undefined && !row.nested
        ? [element("span", { className: "session-code" }, row.session)]
        : [];
    const name = element("span", { className: "list-row-name" }, row.name);
    const ended = !row.running ? [element("span", { className: "list-row-meta" }, "Ended")] : [];
    const badge =
      row.editor !== undefined ? [element("span", { className: "agent-badge" }, row.editor)] : [];
    const link = element(
      "a",
      {
        className: `list-row terminal${shown ? " shown" : ""}${row.where ? " placed" : ""}`,
        href: row.address ?? at(`#/terminal/${encodeURIComponent(row.id)}`),
        title: [row.editor, row.cwd ?? row.id].filter(Boolean).join(" in "),
      },
      icon(row.editor !== undefined ? "code" : "terminal", 13),
      ...(row.where
        ? [
            element(
              "span",
              { className: "list-row-lines" },
              element("span", { className: "list-row-line" }, ...code, name, ...ended),
              element("span", { className: "list-row-line" }, placeOf(row.where), ...badge),
            ),
          ]
        : [...code, name, ...inWorktree(row.within), ...ended, ...badge]),
    );
    indent(link, row.depth);
    link.dataset.key = row.key;
    link.dataset.terminal = row.id;
    link.dataset.kind = "terminal";
    if (row.session !== undefined) link.dataset.conversation = row.session;
    if (!row.running) link.dataset.ended = "";
    if (row.cwd !== null) link.dataset.start = at(newSessionHref(row.cwd));
    if (shown) link.ariaCurrent = "page";
    return link;
  }
  if (row.kind === "session") {
    const code = row.code
      ? [
          row.parent === undefined
            ? element("span", { className: "session-code" }, row.code)
            : element(
                "span",
                { className: "session-code", title: `Managed by ${row.parent}` },
                `↳${row.code}`,
              ),
        ]
      : [];
    const name = element("span", { className: "list-row-name" }, row.name);
    const time = element("span", { className: "list-row-meta" }, when(row.at, now));
    const badge = element("span", { className: "agent-badge" }, row.agent);
    const { under, code: conversation } = row;
    const toggle =
      under && conversation !== undefined
        ? [underToggle(under, () => turn(underKey(conversation), !under.open))]
        : [];
    const link = element(
      "a",
      {
        className: `list-row session${shown ? " shown" : ""}${row.where ? " placed" : ""}${row.nested ? " nested" : ""}${row.last ? " last" : ""}`,
        href: at(`#/session/${encodeURIComponent(row.id)}`),
        title: row.from === undefined && !row.nested ? row.id : `${row.id}, ${row.agent}`,
      },
      glyph(row.state, 13, row.unread),
      ...(row.where
        ? [
            element(
              "span",
              { className: "list-row-lines" },
              element("span", { className: "list-row-line" }, ...code, name, time),
              element("span", { className: "list-row-line" }, placeOf(row.where), ...toggle, badge),
            ),
          ]
        : [
            ...code,
            name,
            ...inWorktree(row.within),
            ...(row.from === undefined
              ? []
              : [
                  element(
                    "span",
                    { className: "list-row-meta list-row-from", title: `In ${row.from.path}` },
                    row.from.name,
                  ),
                ]),
            time,
            // The archive's rows say where each worked in its place, and one deep under
            // another has no room for it beside its name.
            ...(row.from === undefined && !row.nested ? [badge] : []),
          ]),
    );
    indent(link, row.depth);
    link.dataset.key = row.key;
    link.dataset.session = row.id;
    link.dataset.kind = "session";
    if (under) link.ariaExpanded = String(under.open);
    if (row.code !== undefined) link.dataset.conversation = row.code;
    link.dataset.stage = row.stage;
    if (row.stage === "closed")
      offerActs(
        link,
        olderActs("Delete this and older…", `${row.name} and older`, row.id, archive, place),
      );
    if (row.startIn !== undefined) link.dataset.start = at(newSessionHref(row.startIn));
    if (shown) link.ariaCurrent = "page";
    return link;
  }
  if (row.kind === "file" && row.note)
    return indented(
      element("div", { className: "list-row dim vacant-note", title: row.path }, row.name),
      row.depth,
    );
  const folds = row.kind !== "file" || row.directory;
  const act = (where: OpenWhere) => {
    if (folds) turn(row.key, !row.open);
    else if (row.kind === "file") place.openFile?.(row.path, where);
  };
  const drawn = element("div", { className: "list-row", role: "button", tabIndex: 0 });
  drawn.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("a, button")) return;
    act(askedWhere(event));
  });
  drawn.addEventListener("keydown", (event) => {
    if (event.target !== drawn) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      act(askedWhere(event));
    }
  });
  if (folds) drawn.ariaExpanded = String(row.open);
  drawn.dataset.key = row.key;
  drawn.dataset.kind = row.kind;
  indent(drawn, row.depth);
  const chevron = () => mark(row.open ? "chevron-down" : "chevron-right", 13);
  switch (row.kind) {
    case "environment": {
      const note = headingNote(headed, standing);
      drawn.classList.add("environment");
      if (headed.environment) drawn.dataset.environment = headed.environment;
      if (headed.seen) drawn.dataset.seen = headed.seen;
      if (standing !== undefined) drawn.classList.add("unlinked");
      if (note === undefined) drawn.classList.add("alone");
      drawn.append(
        chevron(),
        element(
          "span",
          { className: "machine-tile" },
          icon(headed.seen === "remote" ? "device-desktop-share" : "device-desktop", 16),
          element("span", {
            className: `standing-dot ${standing === undefined ? "ok" : "off"}`,
            title: standing === undefined ? "Linked" : `Not linked: ${standing}`,
          }),
        ),
        element("span", { className: "list-row-name", title: row.name }, row.name),
        ...(note === undefined
          ? []
          : [
              element(
                "span",
                { className: "environment-note", title: headed.machine ?? headed.name },
                note,
              ),
            ]),
      );
      if (!row.open && row.waiting > 0)
        drawn.append(element("span", { className: "waiting-count" }, String(row.waiting)));
      if (place.addWorkspace) drawn.append(action("plus", "Add a workspace", place.addWorkspace));
      drawn.append(rowMenu());
      offerActs(drawn, [
        ...(place.addWorkspace
          ? [{ label: "Add a workspace…", icon: "folder-plus" as const, run: place.addWorkspace }]
          : []),
        ...(place.rename
          ? [{ label: "Rename this machine…", icon: "pencil" as const, run: place.rename }]
          : []),
        ...closeActs(row.name, every, place),
        ...(place.remove
          ? [
              {
                label: "Remove this machine…",
                icon: "trash" as const,
                run: place.remove,
                last: true,
              },
            ]
          : []),
      ]);
      break;
    }
    case "workspace":
      drawn.classList.add("head");
      drawn.title = row.path;
      drawn.append(
        mark(row.open ? "folder-open" : "folder", 14),
        element("span", { className: "list-row-name" }, row.name),
        ...running(row.running),
      );
      if (row.startTerminal !== undefined) drawn.dataset.terminalCwd = row.startTerminal;
      if (!row.scratch) drawn.dataset.start = at(newSessionHref(row.path));
      drawn.append(rowMenu());
      offerActs(drawn, [
        ...closeActs(row.name, row.closable, place),
        ...(place.moveFolder && !row.scratch
          ? (place.elsewhere?.() ?? []).map(({ key, name }) => ({
              label: `Move to ${name}`,
              icon: "folder-share" as const,
              run: () => place.moveFolder?.(row.path, key),
            }))
          : []),
        ...(place.hideFolder && !row.scratch
          ? [
              {
                label: "Remove from the tree",
                icon: "folder-minus" as const,
                run: () => place.hideFolder?.(row.path),
                disabled: !row.left,
                last: true,
              },
            ]
          : []),
      ]);
      break;
    case "group":
      drawn.classList.add("group");
      drawn.append(chevron(), element("span", { className: "list-row-name" }, row.name));
      drawn.append(...headingCounts(row.name, row.count, row.running));
      // A row of terminals in no known folder asks for one, as its buttons do.
      if (row.startTerminal === null) drawn.dataset.terminalChoose = "";
      else if (row.startTerminal !== undefined) drawn.dataset.terminalCwd = row.startTerminal;
      if (row.session !== undefined) drawn.dataset.conversation = row.session;
      if (row.startTerminal !== undefined) drawn.append(rowMenu());
      break;
    case "archive":
      drawn.classList.add(row.period ? "group" : "head");
      drawn.append(
        row.period ? chevron() : mark("archive", 14),
        element("span", { className: "list-row-name" }, row.name),
        ...counts([
          countOf(
            "message",
            row.ids.length,
            `${row.ids.length} closed ${row.ids.length === 1 ? "session" : "sessions"}`,
          ),
        ]),
        rowMenu(),
      );
      offerActs(drawn, archiveActs(row, archive, place));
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
        ...running(row.running),
        rowMenu(),
      );
      drawn.dataset.start = at(newSessionHref(row.path));
      offerActs(drawn, [
        ...closeActs(row.name, row.closable, place),
        ...(place.deleteWorktree && !row.scratch
          ? [
              {
                label: "Delete worktree…",
                icon: "trash" as const,
                run: () => place.deleteWorktree?.(row.path, row.name, row.closable),
                last: true,
              },
            ]
          : []),
      ]);
      break;
    case "file":
      drawn.classList.add("file");
      drawn.title = row.path;
      if (row.directory) drawn.dataset.kind = "directory";
      if (row.name.startsWith(".")) drawn.classList.add("dim");
      drawn.append(
        ...(row.directory ? [chevron()] : [element("span", { className: "chevron-gap" })]),
        mark(row.directory ? (row.open ? "folder-open" : "folder") : "file", 14),
        element("span", { className: "list-row-name" }, row.name),
      );
      if (!row.directory)
        offerActs(
          drawn,
          (place.editors?.() ?? []).map(({ id, name }) => ({
            label: `Open in ${name}`,
            icon: "code" as const,
            run: () => place.openFile?.(row.path, "here", id),
          })),
        );
      break;
  }
  return drawn;
}

/** The button showing a row's menu, at the end of the row. */
function rowMenu(): HTMLElement {
  const button = element(
    "button",
    {
      type: "button",
      className: "icon-button list-row-start",
      title: "More",
      ariaLabel: "More",
      ariaHasPopup: "menu",
    },
    icon("dots", 14),
  );
  button.addEventListener("click", () => askRowMenu(button));
  return button;
}

/** The ways to close what runs in the folder called `name`; one with nothing to close is disabled. */
function closeActs(
  name: string,
  closable: Closable,
  place: SidebarMachine,
): (RowAct & { run(): void })[] {
  const { closeAll } = place;
  if (!closeAll) return [];
  return closings(closable).map(({ label, icon, closes }) => ({
    label,
    icon,
    disabled: !closesAny(closes),
    run: () => closeAll(name, closes),
  }));
}

/** Deleting what is in the archive, or in a period of it, and what was closed before that. */
function archiveActs(
  { name, period, ids }: Extract<TreeRow, { kind: "archive" }>,
  archive: readonly string[],
  place: SidebarMachine,
): (RowAct & { run(): void })[] {
  const { deleteArchived } = place;
  if (!deleteArchived) return [];
  if (!period)
    return [
      {
        label: "Delete archived sessions…",
        icon: "trash",
        run: () => deleteArchived("archived sessions", ids),
      },
    ];
  return [
    {
      label: `Delete ${name}…`,
      icon: "trash",
      run: () => deleteArchived(name, ids),
    },
    ...olderActs(`Delete ${name} and older…`, `${name} and older`, ids[0], archive, place),
  ];
}

/** Deleting the session `from` of the archive and all closed before it. */
function olderActs(
  label: string,
  which: string,
  from: string | undefined,
  archive: readonly string[],
  place: SidebarMachine,
): (RowAct & { run(): void })[] {
  const { deleteArchived } = place;
  if (!deleteArchived || from === undefined) return [];
  return [
    {
      label,
      icon: "trash",
      run: () => deleteArchived(which, archive.slice(archive.indexOf(from))),
    },
  ];
}

const COUNTED = [
  ["sessions", "message", "session", "sessions"],
  ["terminals", "terminal", "terminal", "terminals"],
  ["editors", "code", "editor", "editors"],
] as const;

/** Where a row of the list works, under its name: its workspace, and its worktree where that differs. */
function placeOf(where: Where): HTMLElement {
  return element(
    "span",
    { className: "list-row-meta list-row-place", title: `In ${where.path}` },
    where.worktree === undefined ? where.workspace : `${where.workspace} › ${where.worktree}`,
  );
}

/** The mark of a row that is in a worktree, which its title names. */
function inWorktree(name: string | undefined): HTMLElement[] {
  if (name === undefined) return [];
  return [
    element("span", { className: "list-row-meta", title: `In ${name}` }, icon("git-branch", 12)),
  ];
}

/** How many folders a heading holds, then what runs under it, as its workspace counts it. */
function headingCounts(name: string, count: number, every?: Running): HTMLElement[] {
  const folders =
    name === "Worktrees"
      ? [countOf("git-branch", count, `${count} ${count === 1 ? "worktree" : "worktrees"}`)]
      : name === "Folders"
        ? [countOf("folder", count, `${count} ${count === 1 ? "folder" : "folders"}`)]
        : [];
  return counts([...folders, ...(every ? runningOf(every) : [])]);
}

/** How many of each kind run in a workspace or a worktree; a kind with none is left out. */
function running(every: Running): HTMLElement[] {
  return counts(runningOf(every));
}

function runningOf(every: Running): HTMLElement[] {
  return COUNTED.filter(([kind]) => every[kind] > 0).map(([kind, mark, one, many]) => {
    const count = every[kind];
    return countOf(mark, count, `${count} ${count === 1 ? one : many} open`);
  });
}

function countOf(mark: IconName, count: number, title: string): HTMLElement {
  return element("span", { className: "running-count", title }, icon(mark, 11), String(count));
}

function counts(drawn: readonly HTMLElement[]): HTMLElement[] {
  return drawn.length === 0 ? [] : [element("span", { className: "running-counts" }, ...drawn)];
}

function indent(row: HTMLElement, depth: number): void {
  row.style.paddingLeft = `${8 + depth * STEP}px`;
  row.style.setProperty("--depth", String(depth));
  row.dataset.depth = String(depth);
}

/** The button on a session's row in the list that hides what hangs under it or shows it again, saying how many of each. */
function underToggle(under: Under, turn: () => void): HTMLElement {
  const { open } = under;
  const kinds = COUNTED.filter(([kind]) => under[kind] > 0);
  const named = kinds.map(([kind, , one, many]) => {
    const count = under[kind];
    const called =
      kind === "sessions" ? (count === 1 ? "child" : "children") : count === 1 ? one : many;
    return `${count} ${called}`;
  });
  const what = `its ${new Intl.ListFormat("en").format(named)}`;
  const button = element(
    "button",
    {
      type: "button",
      className: "fold-toggle",
      title: open ? `Hide ${what}` : `Show ${what}`,
      ariaLabel: open ? `Hide ${what}` : `Show ${what}`,
    },
    icon(open ? "chevron-down" : "chevron-right", 12),
    ...kinds.map(([kind, mark]) =>
      element(
        "span",
        { className: "fold-toggle-kind" },
        icon(mark, 10),
        element("span", { className: "fold-toggle-count" }, String(under[kind])),
      ),
    ),
  );
  button.addEventListener("click", (event) => {
    // The row around it is a link to the session, which this does not open.
    event.preventDefault();
    event.stopPropagation();
    turn();
  });
  return button;
}

function indented(row: HTMLElement, depth: number): HTMLElement {
  indent(row, depth);
  return row;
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

/** What `waiting` draws from. */
function waitingFrom(sessions: readonly Session[], shown: string | undefined): unknown {
  return [
    needing(sessions).map((session) => [
      session.id,
      session.id === shown,
      sessionState(session),
      session.unread,
      sessionName(session),
      session.cwd,
      session.workspace,
    ]),
    keysOf("session.prev_waiting"),
    keysOf("session.next_waiting"),
  ];
}

/** The sessions that need the user, under a heading of their own; none, nothing. */
function waiting(
  sessions: readonly Session[],
  shown: string | undefined,
  at: (hash: string) => string,
): HTMLElement[] {
  const waits = needing(sessions);
  if (waits.length === 0) return [];
  return [
    element("div", { className: "sidebar-divider" }),
    element(
      "div",
      { className: "sidebar-title" },
      element("span", {}, "Needs you"),
      element(
        "span",
        { className: "sidebar-title-keys", title: "The previous and the next that needs you" },
        ...(["session.prev_waiting", "session.next_waiting"] as const).flatMap((action) => {
          const keys = keysOf(action);
          return keys === undefined ? [] : [element("kbd", {}, shownKey(keys))];
        }),
      ),
    ),
    element(
      "nav",
      { className: "list-rows sidebar-inbox", ariaLabel: "Needs you" },
      ...waits.map((session) => {
        const link = element(
          "a",
          {
            className: `list-row session${session.id === shown ? " shown" : ""}`,
            href: at(`#/session/${encodeURIComponent(session.id)}`),
          },
          glyph(sessionState(session), 13, session.unread),
          element(
            "span",
            { className: "sidebar-inbox-text" },
            element("span", { className: "list-row-name" }, sessionName(session)),
            element(
              "span",
              { className: "sidebar-inbox-sub", title: session.cwd },
              baseName(session.workspace),
            ),
          ),
        );
        link.dataset.key = `session:${session.id}`;
        link.dataset.session = session.id;
        return link;
      }),
    ),
  ];
}
