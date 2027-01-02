import { init } from "@adroit/link";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, userEvent, within } from "storybook/test";
import { closeAsked, closeInsteadAsked } from "../src/close-all.ts";
import type { DeviceStorage } from "../src/device.ts";
import { element } from "../src/dom.ts";
import { deleteArchivedAsked, deleteSessionAsked } from "../src/forget.ts";
import { keepOpened, keptOpened } from "../src/list-folds.ts";
import { addPrompts, askDialog, environmentDialog, machineDialog } from "../src/machine-add.ts";
import { bindKeys, type Row } from "../src/page-keys.ts";
import { revealLabel } from "../src/row-menu.ts";
import { bindRowMenu } from "../src/row-menu-dom.ts";
import { rememberAgentLabels, type Session, stageOf } from "../src/sessions.ts";
import { shell } from "../src/shell.ts";
import { type Heading, type Places, sidebar } from "../src/sidebar.ts";
import { every, sidebarFrame } from "../src/sidebar-frame.ts";
import type { Terminal } from "../src/terminals.ts";
import type { Part } from "../src/tree-rows.ts";
import type { Folder } from "../src/work.ts";
import { deleteWorktreeAsked } from "../src/worktree-delete.ts";
import { NOW } from "./machine.ts";
import { BUILD, machinesHere, STUDIO } from "./machines.ts";

const meta: Meta = { title: "Tree" };
export default meta;

const SRC = "/Users/me/src";
const APP = `${SRC}/bookshop`;
const MAP = `${SRC}/weather-map`;
const SCRATCH = "/Users/me/.local/share/adroit/scratch";
const HOUR = 3_600_000;

function session(code: string, title: string, workspace: string, more: Partial<Session> = {}) {
  return {
    id: code,
    code,
    title,
    cwd: more.worktree ?? workspace,
    workspace,
    worktree: workspace,
    agent: "claude",
    started: NOW - HOUR,
    running: true,
    waiting: false,
    state: "idle",
    ...more,
  } satisfies Session;
}

function terminal(id: string, workspace: string, more: Partial<Terminal> = {}): Terminal {
  return {
    id,
    title: "zsh",
    cwd: more.worktree ?? workspace,
    workspace,
    worktree: workspace,
    running: true,
    rows: 24,
    cols: 80,
    ...more,
  };
}

const TREE = `${APP}/.claude/worktrees/keep-the-cart`;
const SESSIONS: Session[] = [
  session("k7f3", "Add a search box to the catalogue", APP, { state: "working" }),
  session("n3vb", "Index the catalogue for the search", APP, {
    state: "working",
    started: NOW - HOUR / 2,
    parent: { code: "k7f3", present: true },
  }),
  session("m2pq", "Keep the cart after signing in", APP, { state: "working", worktree: TREE }),
  session("r5tn", "Convert units in ingredients", `${SRC}/recipe-box`, {
    state: "sleeping",
    running: false,
  }),
  session("c8wd", "Cache the map tiles", MAP, { started: NOW - 30 * HOUR }),
  session("h4xz", "Explain the forecast service", MAP, {
    state: "sleeping",
    running: false,
    started: NOW - 31 * HOUR,
  }),
];
const ARCHIVED: Session[] = (
  [
    ["b3fk", "Sort the reviews by date", APP, 2],
    ["w9js", "Say which stores have a book", APP, 5],
    ["p6xc", "Try the new tile format", MAP, 26],
    ["d2vn", "Plan the garden diary", `${SRC}/garden-diary`, 24 * 5],
    ["z4hm", "Read recipes from a photo", `${SRC}/recipe-box`, 24 * 6],
    ["t8qr", "Draw the wind", MAP, 24 * 70],
    ["g5yb", "Start the bookshop", APP, 24 * 500],
  ] as const
).map(([code, title, workspace, hours]) =>
  session(code, title, workspace, {
    state: "stopped",
    running: false,
    started: NOW - (hours + 1) * HOUR,
    closed: NOW - hours * HOUR,
  }),
);
const TERMINALS: Terminal[] = [
  terminal("t1", APP, { title: "README.md - nvim", editor: "Neovim", session: "k7f3" }),
  terminal("t2", APP, { title: "npm run dev", worktree: TREE }),
  terminal("t3", MAP),
  terminal("e1", APP, { title: "cart.ts", editor: "Helix", worktree: TREE }),
  terminal("e3", `${SRC}/recipe-box`, { title: "notes.md", editor: "Monaco" }),
  terminal("e2", MAP, { title: "tiles.sql", editor: "Emacs" }),
  terminal("t4", MAP, { title: "npm start" }),
];

function listed(...names: string[]): Folder {
  return {
    state: "listed",
    truncated: false,
    entries: names.map((name) => ({
      name: name.replace(/\/$/, ""),
      directory: name.endsWith("/"),
    })),
  };
}

const PLACES: Places = {
  scratch: SCRATCH,
  worktrees: new Map([
    [
      APP,
      [
        { path: APP, name: "main" },
        { path: TREE, name: "keep-the-cart" },
        { path: `${APP}/.claude/worktrees/gift-cards`, name: "gift-cards" },
        { path: `${APP}/.claude/worktrees/faster-checkout`, name: "faster-checkout" },
      ],
    ],
  ]),
  files: new Map([
    [APP, listed(".github/", "src/", "docs/", "tests/", "LICENSE", "package.json", "README.md")],
    [`${APP}/docs`, listed("api/", "guides/", "overview.md")],
  ]),
};

function tree(
  name: string,
  log: (text: string) => void,
  others: readonly string[] = [],
  storage?: DeviceStorage,
) {
  rememberAgentLabels({ op: "agents", agents: ["claude"], labels: { claude: "Claude Code" } });
  const made = sidebar(
    () => NOW,
    { name },
    () => log(`Start a scratch session in ${name}`),
    {
      at: (hash) => hash,
      open: (hash) => log(`Show ${hash}`),
      hideFolder: (path) => log(`Remove ${path}`),
      elsewhere: () => others.map((one) => ({ key: one, name: one })),
      moveFolder: (path, to) => log(`Move ${path} to ${to}`),
      closeAll: (folder, closes) =>
        askDialog(closeAsked(folder, closes), () => log(`Closed ${JSON.stringify(closes)}`)),
      deleteArchived: (which, ids) =>
        askDialog(deleteArchivedAsked(which, ids.length), () => log(`Deleted ${ids.join(", ")}`)),
      deleteWorktree: (path, called, closes) =>
        askDialog(deleteWorktreeAsked(called, closes), () => log(`Delete ${path}`)),
      addWorkspace: () => log(`Add a workspace to ${name}`),
      openFile: (path, where) => log(`Edit ${path} ${where === "tab" ? "in a new tab" : "here"}`),
    },
    storage && {
      kept: () => keptOpened(storage, name),
      keep: (opened) => keepOpened(storage, name, opened),
    },
  );
  made.element.dataset.machine = name;
  return made;
}

let bound: AbortController | undefined;

function page(width: number, names: readonly string[], storage?: DeviceStorage) {
  const frame = shell();
  frame.sidebar.style.setProperty("--panel-width", `${width}px`);
  const told = element("output", { className: "center-content" });
  const log = (text: string) => {
    told.textContent = text;
  };
  const others = (name: string) => names.filter((one) => one !== name);
  const environments = new Map(names.map((name) => [tree(name, log, others(name), storage), name]));
  const made = [...environments.keys()];
  const all = sidebarFrame({
    ...(storage ? { storage } : {}),
    find: () => log("Go to anything"),
    addEnvironment: () => log("Add an environment"),
    addMachine: () => log("Add a machine"),
    machines: () => log("Show the machines"),
    closeAll: (closes) =>
      askDialog(closeAsked("every environment", every([...closes.values()])), () =>
        log(`Closed in ${[...closes.keys()].map((one) => environments.get(one)).join(", ")}`),
      ),
    deleteArchived: (archived) => {
      const ids = [...archived.values()].flat();
      askDialog(deleteArchivedAsked("the archived sessions of every environment", ids.length), () =>
        log(`Deleted ${ids.join(", ")}`),
      );
    },
  });
  const trees = all.element;
  frame.sidebar.append(
    trees,
    addPrompts({
      environment: () => log("Add an environment"),
      machine: () => log("Add a machine"),
    }),
  );
  frame.center.append(told);
  let sessions = [...SESSIONS, ...ARCHIVED];
  const on = (id: string | undefined) => sessions.find((one) => one.id === (id ?? "k7f3"));
  const close = (row?: Row) => {
    const one = on(row?.session);
    sessions = sessions.map((other) =>
      other.id === one?.id
        ? { ...other, running: false, state: "stopped" as const, closed: NOW }
        : other,
    );
    draw();
  };
  const forget = (row?: Row) => {
    const one = on(row?.session);
    if (one)
      askDialog(deleteSessionAsked(one.title ?? one.id), () => {
        sessions = sessions.filter((other) => other.id !== one.id);
        draw();
      });
  };
  const where = (row?: Row) => row?.cwd ?? on(row?.session)?.cwd;
  bound?.abort();
  bound = new AbortController();
  const run = bindKeys(frame, {
    waiting() {},
    scratch: () => log("Start a scratch session"),
    draft: (row) => log(`Start a session in ${where(row)}`),
    terminal: (command, row) => log(`Open ${command[0] ?? "a terminal"} in ${where(row)}`),
    rename: (id) => log(`Rename ${on(id)?.title}`),
    stop(row, area) {
      const one = on(row?.session);
      if (!one) return;
      if (stageOf(one) === "closed") return forget(row);
      if (stageOf(one) === "resting") return close(row);
      if (one.state === "working") {
        const { title, lost, go } = closeInsteadAsked(one.title ?? one.id, "its agent is working");
        return askDialog({ title, body: lost, go, risk: "danger" }, () => close(row), {
          action: "program.stop",
          area,
        });
      }
      sessions = sessions.map((other) =>
        other.id === one.id ? { ...other, running: false, state: "sleeping" as const } : other,
      );
      draw();
    },
    close,
    forget,
    signal: bound.signal,
  });
  bindRowMenu(trees, {
    run,
    scratch: (machine) => log(`Start a scratch session in ${machine}`),
    reveal: () => ({
      label: (directory) => revealLabel(navigator.userAgent, directory),
      show: (path) => log(`Open ${path} in the file manager`),
    }),
    environment: (change) => log(`${change} an environment`),
  });
  all.list(made);
  const [first] = made;
  const draw = () =>
    first?.update(sessions, "k7f3", TERMINALS, undefined, [
      {
        path: `${SRC}/garden-diary`,
        workspace: `${SRC}/garden-diary`,
        agent: "claude",
        started: 0,
      },
    ]);
  draw();
  addEventListener(
    "fixture-retitle",
    () => {
      sessions = sessions.map((one) => ({ ...one, title: `${one.title}, renamed` }));
      draw();
    },
    { signal: bound.signal },
  );
  for (const one of made)
    one.places(one === first ? PLACES : { scratch: SCRATCH, files: new Map() });
  return { frame, trees };
}

function press(trees: HTMLElement, ...keys: string[]) {
  for (const key of keys)
    trees.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.click();
}

/** A machine's workspaces, with what runs in each; the parts hidden stay so once it is drawn again. */
export const Workspaces: StoryObj = {
  render: () => page(420, ["workstation"], localStorage).frame.element,
};

/** The same in the width the sidebar starts with. */
export const StartingWidth: StoryObj = { render: () => page(280, ["workstation"]).frame.element };

/** The files of a workspace, opened. */
export const FilesOpened: StoryObj = {
  render: () => {
    const { frame, trees } = page(420, ["workstation"]);
    press(trees, `files:${APP}`, `folder:${APP}:${APP}/docs`);
    return frame.element;
  },
};

/** A file opened with Enter, then in a tab of its own with Shift held, and the menu its row offers. */
export const FileMenu: StoryObj = {
  render: () => {
    const { frame, trees } = page(420, ["workstation"]);
    press(trees, `files:${APP}`);
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const path = `${APP}/README.md`;
    const row = canvasElement.querySelector<HTMLElement>(`[data-kind="file"][title="${path}"]`);
    if (!row) throw new Error("no row for the file");
    for (const [shiftKey, does] of [
      [false, `Edit ${path} here`],
      [true, `Edit ${path} in a new tab`],
    ] as const) {
      row.focus();
      row.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, shiftKey }),
      );
      const told = canvasElement.querySelector(".center-content")?.textContent;
      if (told !== does) throw new Error(`Enter did: ${told}, not: ${does}`);
    }
    const at = row.getBoundingClientRect();
    row.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: at.left + 60,
        clientY: at.bottom,
      }),
    );
  },
};

/** Every workspace folded: what runs in each, then Scratch. */
export const Folded: StoryObj = {
  render: () => {
    const { frame, trees } = page(420, ["workstation"]);
    press(trees, ...[APP, `${SRC}/recipe-box`, MAP].map((path) => `workspace:${path}`));
    return frame.element;
  },
};

/** The menu a workspace's row offers. */
export const WorkspaceMenu: StoryObj = {
  render: () => page(420, ["workstation"]).frame.element,
  play: async ({ canvasElement }) => {
    canvasElement
      .querySelector<HTMLElement>(`[data-key="workspace:${CSS.escape(MAP)}"] [title="More"]`)
      ?.click();
  },
};

/** The menu a worktree's row offers. */
export const WorktreeMenu: StoryObj = {
  render: () => page(420, ["workstation"]).frame.element,
  play: async ({ canvasElement }) => {
    canvasElement
      .querySelector<HTMLElement>(`[data-key="worktree:${CSS.escape(TREE)}"] [title="More"]`)
      ?.click();
  },
};

/** Presses the keys that put a session to sleep on the row `key`. */
function endByKeys(canvas: HTMLElement, key: string, repeat = false) {
  const row = canvas.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  if (!row) throw new Error(`no row ${key}`);
  row.focus();
  for (const pressed of [
    { key: "q", ctrlKey: true },
    { key: "C", shiftKey: true, repeat },
  ])
    row.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...pressed }),
    );
}

const asked = () => document.querySelector("dialog[open]")?.textContent;

/** The menu of the row `key`, or its entry `label`. */
function rowMenuEntry(canvas: HTMLElement, key: string, label: string) {
  const row = canvas.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  if (!row) throw new Error(`no row ${key}`);
  const at = row.getBoundingClientRect();
  row.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: at.left + 60,
      clientY: at.bottom,
    }),
  );
  const menu = document.querySelector<HTMLElement>(".context-menu");
  if (!menu) throw new Error(`the row ${key} shows no menu`);
  return within(menu).getByRole("menuitem", { name: label });
}

/** A session put to sleep, closed and deleted by the same keys, which held down do only the first. */
export const EndedStepByStep: StoryObj = {
  render: () => page(420, ["workstation"]).frame.element,
  play: async ({ canvasElement }) => {
    const row = () => canvasElement.querySelector<HTMLElement>('[data-key="session:c8wd"]');
    endByKeys(canvasElement, "session:c8wd");
    expect(row()?.dataset.stage).toBe("resting");
    endByKeys(canvasElement, "session:c8wd", true);
    expect(row()?.dataset.stage).toBe("resting");
    endByKeys(canvasElement, "session:c8wd");
    expect(row()).toBeNull();
    expect(asked()).toBeUndefined();
    // The keys go on from the row that took its place.
    expect(document.activeElement?.closest("[data-key]")).not.toBeNull();
    press(canvasElement, "archive");
    expect(row()?.dataset.stage).toBe("closed");
    endByKeys(canvasElement, "session:c8wd");
    expect(asked()).toContain("Delete Cache the map tiles");
  },
};

/** The keys that put a session to sleep, on one that works: offered to be closed instead, by the same keys. */
export const ClosingAWorkingOne: StoryObj = {
  render: () => page(420, ["workstation"]).frame.element,
  play: async ({ canvasElement }) => {
    endByKeys(canvasElement, "session:m2pq");
    expect(asked()).toContain("Keep the cart after signing in cannot sleep now");
  },
};

/** The closed sessions of every workspace, by when each was closed. */
export const Archived: StoryObj = {
  render: () => {
    const { frame, trees } = page(420, ["workstation"]);
    press(trees, ...[APP, `${SRC}/recipe-box`, MAP].map((path) => `workspace:${path}`), "archive");
    press(trees, "archive:last-week");
    return frame.element;
  },
};

/** The same in the width the sidebar starts with. */
export const ArchivedStartingWidth: StoryObj = {
  render: () => {
    const { frame, trees } = page(280, ["workstation"]);
    press(trees, ...[APP, `${SRC}/recipe-box`, MAP].map((path) => `workspace:${path}`), "archive");
    return frame.element;
  },
};

/** A range of the archive deleted at once, from the menu of a period or of a session. */
export const DeletingARange: StoryObj = {
  render: Archived.render,
  play: async ({ canvasElement }) => {
    const told = () => canvasElement.querySelector(".center-content")?.textContent;
    const go = async (key: string, label: string) => {
      await userEvent.click(rowMenuEntry(canvasElement, key, label));
      const dialog = document.querySelector<HTMLElement>("dialog[open]");
      if (!dialog) throw new Error(`${label} asked nothing`);
      await userEvent.click(within(dialog).getByRole("button", { name: /^Delete/ }));
      return told();
    };
    expect(await go("archive:last-week", "Delete Last week…")).toBe("Deleted d2vn, z4hm");
    expect(await go("archive:last-week", "Delete Last week and older…")).toBe(
      "Deleted d2vn, z4hm, t8qr, g5yb",
    );
    expect(await go("session:z4hm", "Delete this and older…")).toBe("Deleted z4hm, t8qr, g5yb");
    await userEvent.click(rowMenuEntry(canvasElement, "archive", "Delete archived sessions…"));
    expect(asked()).toContain("7 sessions' logs are deleted");
    await userEvent.keyboard("{Escape}");
    // Filtered, every way to delete leaves what is not shown.
    await userEvent.type(within(canvasElement).getByPlaceholderText("Filter"), "wind");
    canvasElement.querySelector<HTMLElement>('[aria-label="More for every environment"]')?.click();
    await userEvent.click(
      within(document.body).getByRole("menuitem", { name: "Delete archived sessions…" }),
    );
    expect(asked()).toContain("1 session's log is deleted");
  },
};

/** The menu of a period of the archive. */
export const ArchivePeriodMenu: StoryObj = {
  render: Archived.render,
  play: async ({ canvasElement }) => {
    rowMenuEntry(canvasElement, "archive:last-week", "Delete Last week…");
  },
};

/** The worktrees and files hidden: what runs in a worktree is listed in its workspace. */
export const PartsHidden: StoryObj = {
  render: () => page(420, ["workstation"]).frame.element,
  play: async ({ canvasElement }) => {
    for (const part of ["files", "worktrees"])
      canvasElement.querySelector<HTMLElement>(`[aria-label="Hide ${part}"]`)?.click();
  },
};

/** The keys of the session rows listed, in their order. */
const listedSessions = (canvas: HTMLElement) =>
  [...canvas.querySelectorAll<HTMLElement>('.sidebar-trees [data-kind="session"]')].map(
    (row) => row.dataset.key,
  );

/**
 * The sessions as a list: those whose agent runs, then those asleep, the
 * newest first in each, where each works under its name, a child folded under
 * its parent until opened, and the archive below. The parts have no toggles meanwhile.
 */
export const AsAList: StoryObj = {
  render: () => page(280, ["workstation"]).frame.element,
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLElement>('[aria-label="Show as a list"]')?.click();
    expect(listedSessions(canvasElement)).toEqual([
      "session:k7f3",
      "session:m2pq",
      "session:c8wd",
      "session:r5tn",
      "session:h4xz",
    ]);
    expect(keysOf(canvasElement, '[data-kind="terminal"], [data-kind="group"]')).toEqual([
      "terminals:list",
      "terminal:t2",
      "terminal:t3",
      "terminal:t4",
      "editors:list",
      "terminal:e1",
      "terminal:e3",
      "terminal:e2",
    ]);
    const place = (key: string) =>
      canvasElement.querySelector(`[data-key="${CSS.escape(key)}"] .list-row-place`)?.textContent;
    expect(place("terminal:t2")).toBe("bookshop › keep-the-cart");
    expect(place("terminal:t3")).toBe("weather-map");
    canvasElement.querySelector<HTMLElement>('[data-key="session:k7f3"] .fold-toggle')?.click();
    expect(keysOf(canvasElement, "[data-key]").slice(1, 5)).toEqual([
      "session:k7f3",
      "session:n3vb",
      "session-editors:k7f3",
      "session-terminal:t1",
    ]);
    expect(place("session-terminal:t1")).toBeUndefined();
    const toggles = () =>
      [...canvasElement.querySelectorAll<HTMLElement>(".part-toggle")]
        .filter((one) => !one.hidden)
        .map((one) => one.ariaLabel);
    expect(toggles()).toEqual(["Hide sessions", "Hide terminals", "Hide editors"]);
    expect(canvasElement.querySelector('[aria-label="Show as a tree"]')).not.toBeNull();
    // With the sessions hidden, the list holds the terminals and editors by their folders, as the tree does.
    canvasElement.querySelector<HTMLElement>('[aria-label="Hide sessions"]')?.click();
    expect(listedSessions(canvasElement)).toEqual([]);
    expect(keysOf(canvasElement, '[data-kind="group"], [data-kind="archive"]')).toEqual([
      "terminals:list",
      "editors:list",
    ]);
    expect(keysOf(canvasElement, '[data-kind="terminal"]')).toContain("terminal:t1");
    expect(place("terminal:t1")).toBe("bookshop");
    expect(toggles()).toEqual(["Show sessions", "Hide terminals", "Hide editors"]);
    canvasElement.querySelector<HTMLElement>('[aria-label="Show sessions"]')?.click();
    expect(listedSessions(canvasElement)).toContain("session:k7f3");
  },
};

/** The keys of the rows `selector` picks out of the trees, in their order. */
const keysOf = (canvas: HTMLElement, selector: string) =>
  [...canvas.querySelectorAll<HTMLElement>(`.sidebar-trees :is(${selector})`)].map(
    (row) => row.dataset.key,
  );

/** The list keeps only what the filter finds, the archive opened, as the tree does. */
export const AsAListFiltered: StoryObj = {
  render: () => page(280, ["workstation"]).frame.element,
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLElement>('[aria-label="Show as a list"]')?.click();
    const filter = canvasElement.querySelector<HTMLInputElement>(".filter-field-input");
    if (!filter) throw new Error("no filter");
    await userEvent.type(filter, "map");
    expect(listedSessions(canvasElement)).toEqual([
      "session:c8wd",
      "session:h4xz",
      "session:p6xc",
      "session:t8qr",
    ]);
  },
};

/** Several environments as lists, each under its heading, and the tree again. */
export const AsAListOfSeveral: StoryObj = {
  render: () => page(420, ["Default", "Work"]).frame.element,
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLElement>('[aria-label="Show as a list"]')?.click();
    expect(canvasElement.querySelectorAll('[data-kind="workspace"]')).toHaveLength(0);
    canvasElement.querySelector<HTMLElement>('[aria-label="Show as a tree"]')?.click();
    expect(canvasElement.querySelectorAll('[data-kind="workspace"]').length).toBeGreaterThan(0);
    canvasElement.querySelector<HTMLElement>('[aria-label="Show as a list"]')?.click();
  },
};

/**
 * The keys switch between the tree and the list, and stay on the session
 * they were on: a child folded away in the tree goes to its parent, and a
 * row the list lacks to the session shown. The menu offers the switch too.
 */
export const SwitchingKeepsTheCursor: StoryObj = {
  render: () => page(280, ["workstation"]).frame.element,
  play: async ({ canvasElement }) => {
    const pressT = (key: string) => {
      const row = canvasElement.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
      if (!row) throw new Error(`no row ${key}`);
      row.focus();
      row.dispatchEvent(
        new KeyboardEvent("keydown", { key: "t", bubbles: true, cancelable: true }),
      );
    };
    const on = () =>
      document.activeElement instanceof HTMLElement
        ? document.activeElement.dataset.key
        : undefined;
    const listing = () =>
      canvasElement.querySelector<HTMLElement>(".view-toggle")?.ariaPressed === "true";
    pressT("session:k7f3");
    expect(listing()).toBe(true);
    expect(on()).toBe("session:k7f3");
    canvasElement.querySelector<HTMLElement>('[data-key="session:k7f3"] .fold-toggle')?.click();
    pressT("session:n3vb");
    expect(listing()).toBe(false);
    expect(on()).toBe("session:k7f3");
    pressT(`workspace:${APP}`);
    expect(listing()).toBe(true);
    expect(on()).toBe("session:k7f3");
    canvasElement.querySelector<HTMLElement>('[aria-label="More for every environment"]')?.click();
    const offered = within(document.body).getByRole("menuitem", { name: /Show as a tree/ });
    expect(offered.textContent).toContain("t");
    await userEvent.keyboard("{Escape}");
  },
};

/**
 * A child in the list rests folded under its parent, whose row shows its
 * children with `l` and folds them away with `h`, or by its button, which says
 * how many there are. Another page with the same storage keeps them opened.
 */
export const FoldingChildrenInTheList: StoryObj = {
  render: () => {
    FOLDS.clear();
    return page(280, ["workstation"], memory(FOLDS)).frame.element;
  },
  play: async ({ canvasElement }) => {
    const press = (key: string, on: string) => {
      const row = canvasElement.querySelector<HTMLElement>(`[data-key="${CSS.escape(on)}"]`);
      if (!row) throw new Error(`no row ${on}`);
      row.focus();
      row.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    };
    const parent = () => canvasElement.querySelector<HTMLElement>('[data-key="session:k7f3"]');
    const toggle = () => parent()?.querySelector<HTMLElement>(".fold-toggle");
    const focused = () =>
      document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : "";
    const counts = () =>
      [...(toggle()?.querySelectorAll(".fold-toggle-count") ?? [])].map((one) => one.textContent);
    const editor = () => canvasElement.querySelector('[data-key="session-terminal:t1"]');
    canvasElement.querySelector<HTMLElement>('[aria-label="Show as a list"]')?.click();
    expect(listedSessions(canvasElement)).not.toContain("session:n3vb");
    expect(editor()).toBeNull();
    expect(parent()?.ariaExpanded).toBe("false");
    press("l", "session:k7f3");
    expect(listedSessions(canvasElement)).toContain("session:n3vb");
    expect(canvasElement.querySelector('[data-key="session:n3vb"]')?.classList).toContain("nested");
    expect(editor()).not.toBeNull();
    expect(parent()?.ariaExpanded).toBe("true");
    expect(toggle()?.getAttribute("aria-label")).toBe("Hide its 1 child and 1 editor");
    expect(counts()).toEqual(["1", "1"]);
    press("h", "session:k7f3");
    expect(listedSessions(canvasElement)).not.toContain("session:n3vb");
    expect(editor()).toBeNull();
    expect(parent()?.ariaExpanded).toBe("false");
    expect(toggle()?.getAttribute("aria-label")).toBe("Show its 1 child and 1 editor");
    expect(counts()).toEqual(["1", "1"]);
    expect(focused()).toBe("session:k7f3");
    press("l", "session:k7f3");
    expect(listedSessions(canvasElement)).toContain("session:n3vb");
    expect(editor()).not.toBeNull();
    expect(focused()).toBe("session:k7f3");
    // The keys reach the row from its button too: l opens the session rather than folding it.
    toggle()?.focus();
    toggle()?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "l", bubbles: true, cancelable: true }),
    );
    expect(listedSessions(canvasElement)).toContain("session:n3vb");
    expect(canvasElement.querySelector(".center-content")?.textContent).toBe("Show #/session/k7f3");
    // Any other button of a row is its own: Enter on the environment's More opens its menu.
    const more = canvasElement.querySelector<HTMLElement>(
      '[data-key="environment"] [title="More"]',
    );
    more?.focus();
    more?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(within(document.body).queryAllByRole("menuitem", { name: /Fold/ })).not.toHaveLength(0);
    await userEvent.keyboard("{Escape}");
    expect(canvasElement.querySelector('[data-key="environment"]')?.ariaExpanded).toBe("true");
    toggle()?.click();
    expect(listedSessions(canvasElement)).not.toContain("session:n3vb");
    expect(canvasElement.querySelector(".center-content")?.textContent).toBe("Show #/session/k7f3");
    press("h", "session:k7f3");
    expect(focused()).toBe("environment");
    const again = () => listedSessions(page(280, ["workstation"], memory(FOLDS)).frame.element);
    const every = async (does: string) => {
      canvasElement
        .querySelector<HTMLElement>('[aria-label="More for every environment"]')
        ?.click();
      await userEvent.click(within(document.body).getByRole("menuitem", { name: does }));
    };
    expect(again()).toContain("session:k7f3");
    expect(again()).not.toContain("session:n3vb");
    await every("Unfold all");
    expect(listedSessions(canvasElement)).toContain("session:n3vb");
    expect(again()).toContain("session:n3vb");
    await every("Fold all");
    expect(listedSessions(canvasElement)).not.toContain("session:n3vb");
    expect(again()).not.toContain("session:n3vb");
    toggle()?.click();
    expect(again()).toContain("session:n3vb");
  },
};

const LATER = [terminal("later", MAP, { session: "c8wd" })];

/**
 * Unfold all opens every session of the list, one with nothing under it yet
 * too: a terminal opened from it later shows, and shows still in another page
 * with the same storage, until Fold all.
 */
export const UnfoldingWhatHangsLaterInTheList: StoryObj = {
  render: () => {
    const frame = shell();
    const one = tree("workstation", () => {});
    one.view("list");
    one.update(SESSIONS, undefined, LATER);
    one.fold(true);
    frame.sidebar.append(one.element);
    return frame.element;
  },
  play: () => {
    const storage = memory(new Map());
    const opened = (terminals: readonly Terminal[], hidden: readonly Part[] = []) => {
      const one = tree("workstation", () => {}, [], storage);
      one.view("list");
      one.hide(new Set(hidden));
      one.update(SESSIONS, undefined, terminals);
      return one;
    };
    const shows = (one: ReturnType<typeof tree>) =>
      one.element.querySelector('[data-key="session-terminal:later"]') !== null;
    const bare = opened([]);
    bare.fold(true);
    bare.update(SESSIONS, undefined, LATER);
    expect(shows(bare)).toBe(true);
    const again = opened(LATER);
    expect(shows(again)).toBe(true);
    again.fold(false);
    expect(shows(opened(LATER))).toBe(false);
    opened(LATER, ["sessions"]).fold(true);
    expect(shows(opened(LATER))).toBe(true);
  },
};

/** What the page keeps between its openings in a story, in place of the browser's storage. */
const FOLDS = new Map<string, string>();
function memory(kept: Map<string, string>): DeviceStorage {
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
  };
}

/** The menu over every environment. */
export const EveryEnvironmentMenu: StoryObj = {
  render: () => page(420, ["Default", "Work"]).frame.element,
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLElement>('[aria-label="More for every environment"]')?.click();
  },
};

/** Environments under one another, and what adds to them below. */
export const SeveralEnvironments: StoryObj = {
  render: () => page(420, ["Default", "Work"]).frame.element,
};

/** A scratch session started in an environment from its heading, whose menu adds a workspace. */
export const StartingInAnEnvironment: StoryObj = {
  render: () => page(420, ["Default", "Work"]).frame.element,
  play: async ({ canvasElement }) => {
    const heading = [...canvasElement.querySelectorAll<HTMLElement>(".list-row.environment")][1];
    if (!heading) throw new Error("the second environment has no heading");
    const told = () => canvasElement.querySelector(".center-content")?.textContent;
    const row = within(heading);
    expect(row.queryByRole("button", { name: "Add a workspace" })).toBeNull();
    await userEvent.click(row.getByRole("button", { name: "New scratch session" }));
    expect(told()).toBe("Start a scratch session in Work");
    for (const [name, does] of [
      [/^Add a workspace/, "Add a workspace to Work"],
      [/^New scratch session/, "Start a scratch session in Work"],
    ] as const) {
      await userEvent.click(row.getByRole("button", { name: "More" }));
      const menu = document.querySelector<HTMLElement>(".context-menu");
      if (!menu) throw new Error("the heading shows no menu");
      await userEvent.click(within(menu).getByRole("menuitem", { name }));
      expect(told()).toBe(does);
    }
  },
};

const HEADINGS: readonly { heading: Heading; standing?: string }[] = [
  { heading: { name: "Work", machine: "workstation", seen: "here" } },
  { heading: { name: "Default", machine: "someone-long-macbook-pro", seen: "remote" } },
  { heading: { name: "Work", machine: "someone-long-macbook-pro", seen: "remote" } },
  { heading: { name: "build-server", seen: "remote" }, standing: "it did not answer" },
];

/** Environments of this computer and of others, in a narrow sidebar: each keeps its name in sight. */
export const OtherMachines: StoryObj = {
  render: () => {
    const frame = shell();
    frame.sidebar.style.setProperty("--panel-width", "232px");
    const all = sidebarFrame({});
    frame.sidebar.append(all.element);
    all.list(
      HEADINGS.map(({ heading, standing }) => {
        const one = sidebar(
          () => NOW,
          heading,
          () => {},
          {
            at: (hash) => hash,
            addWorkspace() {},
          },
        );
        one.linked(standing);
        return one;
      }),
    );
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const rows = [...canvasElement.querySelectorAll<HTMLElement>(".list-row.environment")];
    expect(rows.map((row) => row.querySelector(".environment-note")?.textContent)).toEqual([
      "This computer",
      "someone-long-macbook-pro",
      "someone-long-macbook-pro",
      "Not linked",
    ]);
    expect(rows.map((row) => row.dataset.seen)).toEqual(["here", "remote", "remote", "remote"]);
    for (const row of rows) {
      const edge = row.getBoundingClientRect();
      const name = row.querySelector<HTMLElement>(".list-row-name");
      expect(name?.clientWidth).toBeGreaterThan(0);
      expect(name?.scrollWidth).toBeLessThanOrEqual(name?.clientWidth ?? 0);
      for (const button of row.querySelectorAll("button"))
        expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(edge.right);
    }
  },
};

/** A workspace moved to another environment of its machine from its menu, sessions and all. */
export const MovingAWorkspace: StoryObj = {
  render: () => page(420, ["Default", "Work", "Personal"]).frame.element,
  play: async ({ canvasElement }) => {
    canvasElement
      .querySelector<HTMLElement>(`[data-key="workspace:${CSS.escape(APP)}"] [title="More"]`)
      ?.click();
    const menu = document.querySelector<HTMLElement>(".context-menu");
    if (!menu) throw new Error("the workspace's row shows no menu");
    const offered = within(menu)
      .queryAllByRole("menuitem", { name: /^Move to / })
      .map((one) => one.textContent?.trim());
    expect(offered).toEqual(["Move to Work", "Move to Personal"]);
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Move to Personal" }));
    expect(canvasElement.querySelector(".center-content")?.textContent).toBe(
      `Move ${APP} to Personal`,
    );
  },
};

/** Adding an environment under an id its machine has already. */
export const AddingAnEnvironment: StoryObj = {
  render: () => page(420, ["workstation"]).frame.element,
  play: async () => {
    environmentDialog(machinesHere(), STUDIO, () => {});
    const form = document.querySelector<HTMLFormElement>("dialog[open] .dialog-form");
    const [name, id] = form?.querySelectorAll<HTMLInputElement>(".field-input") ?? [];
    if (!form || !name || !id) throw new Error("the dialog asks for no name and id");
    name.value = "Work";
    name.dispatchEvent(new Event("input"));
    if (id.value !== "work") throw new Error(`the id offered is ${id.value}`);
    form.requestSubmit();
    if (!form.querySelector(".problem")) throw new Error("an id taken was not refused");
  },
};

/** An environment another machine holds already, which the tree leaves out, added to it. */
export const AddingAnotherMachinesEnvironment: StoryObj = {
  render: () => page(420, ["workstation"]).frame.element,
  play: async () => {
    const here = machinesHere();
    environmentDialog(here, STUDIO, () => {});
    const form = document.querySelector<HTMLFormElement>("dialog[open] .dialog-form");
    form?.querySelector<HTMLInputElement>(`input[value="${BUILD}"]`)?.click();
    const offered = [...(form?.querySelectorAll<HTMLElement>("button.dialog-choice") ?? [])].find(
      (one) => one.textContent?.trim().startsWith("Nightly"),
    );
    if (!offered) throw new Error("the other machine's environment is not offered");
    if (form?.querySelector(`input[value="${"c".repeat(64)}"]:not(:disabled)`))
      throw new Error("a machine that is not linked can be chosen");
  },
};

/** Adding a machine heard on the network, its code shown once it is chosen. */
export const AddingAMachine: StoryObj = {
  render: () => page(420, ["workstation"]).frame.element,
  play: async () => {
    await init();
    const asked: string[] = [];
    machineDialog(
      {
        asks: {
          example: "studio.local",
          hint: "The machine's host name or IP address, on your network or Tailscale.",
          wrong: "Give the machine's host name or IP address.",
        },
        read: () => undefined,
        pair: (address, _code, queued) => {
          asked.push(address);
          queued();
          return new Promise(() => {});
        },
        added: () => {},
      },
      machinesHere(),
    );
    const offered = () => [
      ...document.querySelectorAll<HTMLButtonElement>("dialog[open] button.dialog-choice"),
    ];
    for (let tries = 0; offered().length === 0 && tries < 100; tries += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    const [found, ...others] = offered();
    // The window's own machine is heard too, and is not offered.
    if (!found?.textContent?.trim().startsWith("Living room Mac") || others.length > 0)
      throw new Error("not the one machine that is not listed yet is offered");
    found.click();
    if (asked.join() !== "192.168.1.31:7413") throw new Error(`asked to pair: ${asked.join()}`);
    if (!/^\d{3}-\d{3}$/.test(document.querySelector("dialog[open] .code")?.textContent ?? ""))
      throw new Error("no code is shown");
  },
};
