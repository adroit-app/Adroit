import { init } from "@adroit/link";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, userEvent, within } from "storybook/test";
import { closeAsked } from "../src/close-all.ts";
import { element } from "../src/dom.ts";
import { forgetAsked, forgetClosedAsked } from "../src/forget.ts";
import { addPrompts, askDialog, environmentDialog, machineDialog } from "../src/machine-add.ts";
import { bindKeys, type Row } from "../src/page-keys.ts";
import { revealLabel } from "../src/row-menu.ts";
import { bindRowMenu } from "../src/row-menu-dom.ts";
import { rememberAgentLabels, type Session } from "../src/sessions.ts";
import { shell } from "../src/shell.ts";
import { type Places, sidebar } from "../src/sidebar.ts";
import { every, sidebarFrame } from "../src/sidebar-frame.ts";
import type { Terminal } from "../src/terminals.ts";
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

function tree(name: string, log: (text: string) => void, others: readonly string[] = []) {
  rememberAgentLabels({ op: "agents", agents: ["claude"], labels: { claude: "Claude Code" } });
  return sidebar(() => NOW, { name }, undefined, {
    at: (hash) => hash,
    open: (hash) => log(`Show ${hash}`),
    hideFolder: (path) => log(`Remove ${path}`),
    elsewhere: () => others.map((one) => ({ key: one, name: one })),
    moveFolder: (path, to) => log(`Move ${path} to ${to}`),
    closeAll: (folder, closes) =>
      askDialog(closeAsked(folder, closes), () => log(`Closed ${JSON.stringify(closes)}`)),
    forgetClosed: (folder, ids) =>
      askDialog(forgetClosedAsked(folder, ids.length), () => log(`Forgot ${ids.join(", ")}`)),
    deleteWorktree: (path, called, closes) =>
      askDialog(deleteWorktreeAsked(called, closes), () => log(`Delete ${path}`)),
    addWorkspace: () => log(`Add a workspace to ${name}`),
    openFile: (path, where) => log(`Edit ${path} ${where === "tab" ? "in a new tab" : "here"}`),
  });
}

let bound: AbortController | undefined;

function page(width: number, names: readonly string[], storage?: Storage) {
  const frame = shell();
  frame.element.style.setProperty("--sidebar-width", `${width}px`);
  const told = element("output", { className: "center-content" });
  const log = (text: string) => {
    told.textContent = text;
  };
  const others = (name: string) => names.filter((one) => one !== name);
  const environments = new Map(names.map((name) => [tree(name, log, others(name)), name]));
  const made = [...environments.keys()];
  const all = sidebarFrame({
    ...(storage ? { storage } : {}),
    find: () => log("Find a session or folder"),
    addEnvironment: () => log("Add an environment"),
    addMachine: () => log("Add a machine"),
    machines: () => log("Show the machines"),
    closeAll: (closes) =>
      askDialog(closeAsked("every environment", every([...closes.values()])), () =>
        log(`Closed in ${[...closes.keys()].map((one) => environments.get(one)).join(", ")}`),
      ),
    forgetClosed: (closed) => {
      const ids = [...closed.values()].flat();
      askDialog(forgetClosedAsked("every environment", ids.length), () =>
        log(`Forgot ${ids.join(", ")}`),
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
  let sessions = SESSIONS;
  const on = (id: string | undefined) => sessions.find((one) => one.id === (id ?? "k7f3"));
  const forget = (row?: Row) => {
    const one = on(row?.session);
    if (one)
      askDialog(forgetAsked(one.title ?? one.id), () => {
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
    stop(row) {
      const one = on(row?.session);
      if (!one) return;
      if (!one.running) return forget(row);
      sessions = sessions.map((other) =>
        other.id === one.id ? { ...other, running: false, state: "stopped" as const } : other,
      );
      draw();
    },
    forget,
    signal: bound.signal,
  });
  bindRowMenu(trees, {
    run,
    scratch: () => log("Start a scratch session"),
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

/** The keys that stop a session pressed twice: stopped first, then asked whether to forget it. */
export const StoppedTwice: StoryObj = {
  render: () => page(420, ["workstation"]).frame.element,
  play: async ({ canvasElement }) => {
    const row = () => canvasElement.querySelector<HTMLElement>('[data-key="session:c8wd"]');
    const stop = (repeat: boolean) => {
      row()?.focus();
      for (const pressed of [
        { key: "q", ctrlKey: true },
        { key: "C", shiftKey: true, repeat },
      ])
        row()?.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...pressed }),
        );
    };
    const asked = () => document.querySelector("dialog[open]") !== null;
    stop(false);
    if (row()?.dataset.ended === undefined) throw new Error("the session was not stopped");
    stop(true);
    if (asked()) throw new Error("holding the keys asked to forget it");
    stop(false);
    if (!asked()) throw new Error("the second press did not ask to forget it");
  },
};

/** The keys that stop a session, on one asleep: asked at once whether to forget it. */
export const ForgettingASleepingOne: StoryObj = {
  render: () => page(420, ["workstation"]).frame.element,
  play: async ({ canvasElement }) => {
    const row = canvasElement.querySelector<HTMLElement>('[data-key="session:h4xz"]');
    row?.focus();
    for (const pressed of [
      { key: "q", ctrlKey: true },
      { key: "C", shiftKey: true },
    ])
      row?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...pressed }),
      );
    const title = document.querySelector("dialog[open]")?.textContent;
    if (!title?.includes("Forget Explain the forecast service")) throw new Error(`asked: ${title}`);
  },
};

/** Forgetting the closed sessions of a workspace: disabled with none, then asked once one is stopped. */
export const ForgettingClosedOnes: StoryObj = {
  render: () => page(420, ["workstation"]).frame.element,
  play: async ({ canvasElement }) => {
    const offered = () => {
      canvasElement
        .querySelector<HTMLElement>(`[data-key="workspace:${CSS.escape(MAP)}"] [title="More"]`)
        ?.click();
      const found = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (one) => one.textContent?.includes("Forget closed sessions…"),
      );
      if (!found) throw new Error("the menu does not offer to forget closed sessions");
      return found;
    };
    const none = offered();
    if (!none.disabled && none.ariaDisabled !== "true")
      throw new Error("offered though no session is closed");
    await userEvent.keyboard("{Escape}");
    const row = canvasElement.querySelector<HTMLElement>('[data-key="session:c8wd"]');
    row?.focus();
    for (const pressed of [
      { key: "q", ctrlKey: true },
      { key: "C", shiftKey: true },
    ])
      row?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...pressed }),
      );
    offered().click();
    const asked = document.querySelector("dialog[open]")?.textContent;
    if (!asked?.includes("1 session leaves the tree")) throw new Error(`asked: ${asked}`);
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
