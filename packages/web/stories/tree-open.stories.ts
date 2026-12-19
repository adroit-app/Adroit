import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { content } from "../src/content.ts";
import { element } from "../src/dom.ts";
import { draftScreen } from "../src/draft.ts";
import { panes, type Resource } from "../src/layout.ts";
import { bindKeys } from "../src/page-keys.ts";
import { bindRowMenu } from "../src/row-menu-dom.ts";
import { shell } from "../src/shell.ts";
import { sidebar } from "../src/sidebar.ts";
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
      label: (resource) => (resource.kind === "file" ? resource.path : resource.id),
      selected() {},
      changed(layout) {
        shown.textContent = layout.tabs
          .map(
            (tab) =>
              (tab.id === layout.active ? "*" : "") +
              panes(tab.root)
                .map((pane) => (pane.resource.kind === "file" ? "" : pane.resource.id))
                .join("+"),
          )
          .join(" ");
      },
      async mount(resource, pane) {
        if (resource.kind === "draft")
          return draftScreen(pane, {
            focus: false,
            machine: "fixture",
            agents: [{ id: "claude", label: "Claude Code" }],
            cwd: ROOT,
            kept: async () => [],
            choose: async () => null,
            start: async () => undefined,
          });
        const input = element("textarea", { ariaLabel: "Fixture input" });
        pane.center.append(input);
        return { close: () => input.remove() };
      },
    });
    const tree = sidebar(() => NOW, { name: "fixture" }, undefined, undefined, undefined, {
      at: (hash) => hash,
      open: (hash, where) => fixture.open(session(hash.slice("#/session/".length)), where, false),
    });
    frame.sidebar.append(tree.element);
    tree.update(SESSIONS, undefined);
    const run = bindKeys(frame, { waiting() {}, draft() {}, signal: bound.signal });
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
    const started = element("output", { className: "terminal-started" });
    const tree = sidebar(
      () => NOW,
      { name: "mac-studio" },
      async (cwd, command, session) => {
        started.textContent = JSON.stringify({ cwd, command, session });
      },
    );
    frame.sidebar.append(tree.element);
    const worktree = `${ROOT}/.claude/worktrees/redesign`;
    const codes: Record<string, string> = { "s-wait": "k7f3", "s-run": "m2pq" };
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
    tree.update(
      SESSIONS.map((session) => ({ ...session, code: codes[session.id] })),
      "s-wait",
      [
        terminal("t-shell", "zsh", ROOT, "k7f3"),
        terminal("t-vim", "README.md - nvim", ROOT, "k7f3"),
        terminal("t-dev", "just page", worktree, "m2pq"),
        terminal("t-hand", "zsh", worktree),
      ],
    );
    frame.element.append(started);
    return frame.element;
  },
};
