import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { choosingByTouch } from "../src/choosing-view.ts";
import { content } from "../src/content.ts";
import { element } from "../src/dom.ts";
import { draftScreen } from "../src/draft.ts";
import { panes, type Resource } from "../src/layout.ts";
import { bindKeys } from "../src/page-keys.ts";
import { bindRowMenu } from "../src/row-menu-dom.ts";
import { shell } from "../src/shell.ts";
import { sidebar } from "../src/sidebar.ts";
import { sidebarFrame } from "../src/sidebar-frame.ts";
import { NOW, ROOT, SESSIONS } from "./machine.ts";

const meta: Meta = { title: "Tree open" };
export default meta;

let bound: AbortController | undefined;

/** The tree beside the content its rows open in, behind a new session's draft. */
export const FromTheTree: StoryObj = {
  beforeEach: () => () => bound?.abort(),
  render: () => {
    bound = new AbortController();
    const frame = shell();
    const session = (id: string): Resource => ({ kind: "session", machine: "fixture", id });
    const shown = element("output", { className: "layout-shown" });
    const fixture = content(frame, {
      key: "fixture.tree",
      label: (resource) => ("path" in resource ? resource.path : resource.id),
      selected() {},
      changed(layout) {
        shown.textContent = layout.tabs
          .map(
            (tab) =>
              (tab.id === layout.active ? "*" : "") +
              panes(tab.root)
                .map((pane) => ("path" in pane.resource ? "" : pane.resource.id))
                .join("+"),
          )
          .join(" ");
      },
      async mount(resource, pane) {
        if (resource.kind === "draft") {
          const draft = draftScreen(pane, {
            focus: false,
            machine: "fixture",
            agents: [{ id: "claude", label: "Claude Code" }],
            cwd: ROOT,
            kept: async () => [],
            choose: async () => null,
            start: async () => undefined,
          });
          return { draft, unsent: () => draft.unsent(), close: () => draft.close() };
        }
        const input = element("textarea", { ariaLabel: "Fixture input" });
        pane.center.append(input);
        return { close: () => input.remove(), focus: () => input.focus() };
      },
    });
    const choosing = choosingByTouch(frame.sidebar, { matches: false }, bound.signal);
    const tree = sidebar(() => NOW, { name: "fixture" }, undefined, {
      at: (hash) => hash,
      open: (hash, where) =>
        fixture.open(session(hash.slice("#/session/".length)), where, !choosing()),
    });
    const all = sidebarFrame({});
    all.list([tree]);
    frame.sidebar.append(all.element);
    let sessions = SESSIONS;
    tree.update(sessions, undefined);
    addEventListener(
      "fixture-retitle",
      () => {
        sessions = sessions.map((one) => ({ ...one, title: `${one.title}, renamed` }));
        tree.update(sessions, undefined);
      },
      { signal: bound.signal },
    );
    let started = 0;
    const run = bindKeys(frame, {
      waiting() {},
      draft: (_, where) => fixture.open(session(`session-${++started}`), where),
      terminal(_command, _row, where) {
        const folder = fixture.view?.draft?.folder();
        const id = `terminal-${++started}${folder === undefined ? "" : `@${folder}`}`;
        fixture.open({ kind: "terminal", machine: "fixture", id }, where);
      },
      stop(row) {
        sessions = sessions.filter((one) => one.id !== row?.session);
        fixture.prune((one) => one.kind !== "session" || one.id !== row?.session);
        tree.update(sessions, undefined);
      },
      signal: bound.signal,
    });
    bindRowMenu(frame.sidebar, { run }, bound.signal);
    fixture.open({ kind: "draft", machine: "fixture", id: "draft" });
    frame.element.append(shown);
    return frame.element;
  },
};

/** Sessions holding the terminals opened from them, beside terminals opened from none. */
export const SessionsAndTerminals: StoryObj = {
  render: () => {
    const frame = shell();
    const tree = sidebar(() => NOW, { name: "mac-studio" });
    const all = sidebarFrame({});
    all.list([tree]);
    frame.sidebar.append(all.element);
    const worktree = `${ROOT}/.claude/worktrees/redesign`;
    const terminal = (id: string, title: string, cwd: string, session?: string) => ({
      id,
      title,
      cwd,
      workspace: ROOT,
      worktree: cwd,
      running: true,
      rows: 24,
      cols: 80,
      ...(session === undefined ? {} : { session }),
    });
    tree.update(SESSIONS, "s-wait", [
      terminal("t-shell", "zsh", ROOT, "k7f3"),
      terminal("t-vim", "README.md - nvim", ROOT, "k7f3"),
      terminal("t-dev", "just page", worktree, "m2pq"),
      terminal("t-hand", "zsh", worktree),
    ]);
    return frame.element;
  },
};
