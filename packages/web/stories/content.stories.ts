import type { AdroitChat } from "@adroit-app/chat-ui";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, waitFor } from "storybook/test";
import { content } from "../src/content.ts";
import { element } from "../src/dom.ts";
import { Endings } from "../src/ending.ts";
import {
  createLayout,
  openResource,
  parseLayout,
  type Resource,
  serializeLayout,
  splitPane,
} from "../src/layout.ts";
import { type KeyFile, useKeyFile } from "../src/keys.ts";
import { askDialog } from "../src/machine-add.ts";
import { bindKeys } from "../src/page-keys.ts";
import { shell } from "../src/shell.ts";
import { fakeFileStreams, README, ROOT } from "./machine.ts";
import { framed, inWindow } from "./window.ts";

const meta: Meta = { title: "Content" };
export default meta;
export const TabsAndSplits: StoryObj = {
  render: () => {
    const frame = shell();
    const values = new Map<string, string>();
    const keep = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const session: Resource = { kind: "session", machine: "fixture", id: "session-a" };
    const terminal: Resource = { kind: "terminal", machine: "fixture", id: "terminal-a" };
    const state = element("script", { type: "application/json", className: "layout-state" });
    let mounts = 0;
    const fixture = content(frame, {
      keep,
      key: "fixture.layout",
      label: (resource) =>
        resource.kind === "session"
          ? "Session A"
          : "path" in resource
            ? resource.path
            : resource.id === "terminal-a"
              ? "Terminal A"
              : "Terminal B",
      selected() {},
      changed(layout) {
        state.textContent = serializeLayout(layout);
      },
      async mount(resource, pane) {
        const view = element("textarea", {
          ariaLabel: "Fixture input",
          value: resource.kind === "session" ? "Session A" : "Terminal B",
        });
        view.dataset.mountId = String(++mounts);
        view.dataset.resourceId = "path" in resource ? resource.path : resource.id;
        pane.center.append(view);
        pane.details.textContent = resource.kind;
        pane.describes(true);
        return {
          close() {
            view.remove();
          },
          focus() {
            view.focus();
          },
          active(on) {
            view.dataset.active = String(on);
          },
        };
      },
    });
    const reset = () => {
      fixture.replace(
        openResource(openResource(createLayout(), session, { tab: "t1", pane: "p1" }), terminal, {
          tab: "t2",
          pane: "p2",
        }),
      );
    };
    for (const [name, run] of [
      ["Open session A", () => fixture.open(session)],
      ["Open terminal B", () => fixture.open({ ...terminal, id: "terminal-b" })],
      ["Reset layout", reset],
      ["Refresh layout", () => fixture.refresh()],
      ["Split beside", () => fixture.split("columns")],
      [
        "Show file in pane",
        () => {
          const center = frame.center.querySelector<HTMLElement>(
            ".content-pane.focused .content-pane-body",
          );
          if (center)
            fixture.become(center, { kind: "file", machine: "fixture", path: "another.ts" });
        },
      ],
      ["Widen", () => fixture.resize("columns", 0.05)],
      ["Move tab right", () => fixture.moveTab(1)],
      ["Show last tab", () => fixture.lastTab()],
      ["Close tab", () => fixture.closeTab()],
      [
        "Restore layout",
        () => {
          const saved = keep.getItem("fixture.layout");
          fixture.hide();
          fixture.replace(parseLayout(saved));
          fixture.show();
        },
      ],
    ] as const) {
      const button = element("button", { type: "button", className: "button" }, name);
      button.addEventListener("click", run);
      frame.sidebar.append(button);
    }
    reset();
    frame.element.append(state);
    frame.element.dataset.layoutReady = "true";
    return frame.element;
  },
};
/** A conversation shown twice, whose views take images in once `read`, with buttons that open both anew. */
function reopening(read: Promise<void>): HTMLElement {
  const frame = shell();
  const fixture = content(frame, {
    keep: { getItem: () => null, setItem() {} },
    key: "fixture.reopened",
    label: () => "Session A",
    selected() {},
    changed() {},
    async mount(_, pane) {
      const list = element("ul", { ariaLabel: "Attached images" });
      pane.center.append(list);
      const names: string[] = [];
      const attach = (added: readonly string[]) => {
        names.push(...added);
        list.append(...added.map((name) => element("li", {}, name)));
      };
      list.addEventListener("click", () => attach(["shot.png"]));
      return {
        close: () => list.remove(),
        focus() {},
        images: {
          attached: () =>
            names.map((name) => ({
              id: name,
              name,
              mimeType: "image/png",
              data: "AA==",
              size: 1,
            })),
          attach: async (files) => {
            list.ariaBusy = "true";
            await read;
            list.ariaBusy = null;
            attach(files.map((file) => file.name));
          },
        },
      };
    },
  });
  fixture.open({ kind: "session", machine: "fixture", id: "session-a" });
  fixture.split("columns");
  for (const [name, run] of [
    ["Reopen", () => fixture.each((_resource, _view, pane) => fixture.retry(pane))],
    ["Reconnect", () => fixture.remount("fixture")],
  ] as const) {
    const button = element("button", { type: "button", className: "button" }, name);
    button.addEventListener("click", run);
    frame.sidebar.append(button);
  }
  return frame.element;
}

export const ReopenedWithImages: StoryObj = {
  render: () => reopening(Promise.resolve()),
  play: async ({ canvasElement }) => {
    const lists = () => [
      ...canvasElement.querySelectorAll<HTMLElement>('[aria-label="Attached images"]'),
    ];
    const shown = () => lists().map((list) => list.textContent);
    await waitFor(() => expect(shown()).toEqual(["", ""]));
    const before = lists();
    before[0]?.click();
    for (const button of canvasElement.querySelectorAll("button"))
      if (button.textContent === "Reopen") button.click();
    await waitFor(() => expect(shown()).toEqual(["shot.png", ""]));
    expect(lists()).not.toContain(before[0]);
  },
};

let finishReading = () => {};
/** Opened anew once more, by `again`, before the images carried over were taken in. */
function reopenedWhileTaking(again: "Reopen" | "Reconnect"): StoryObj {
  return {
    render: () =>
      reopening(
        new Promise((resolve) => {
          finishReading = resolve;
        }),
      ),
    play: async ({ canvasElement }) => {
      const lists = () => [
        ...canvasElement.querySelectorAll<HTMLElement>('[aria-label="Attached images"]'),
      ];
      const press = (name: string) => {
        for (const button of canvasElement.querySelectorAll("button"))
          if (button.textContent === name) button.click();
      };
      await waitFor(() => expect(lists()).toHaveLength(2));
      lists()[0]?.click();
      lists()[0]?.click();
      press("Reopen");
      await waitFor(() => expect(lists()[0]?.ariaBusy).toBe("true"));
      const taking = lists()[0];
      press(again);
      await waitFor(() => expect(lists()).toHaveLength(2));
      expect(lists()).not.toContain(taking);
      finishReading();
      await waitFor(() =>
        expect(lists().map((list) => list.textContent)).toEqual(["shot.pngshot.png", ""]),
      );
    },
  };
}
export const ReopenedWhileTakingImages = reopenedWhileTaking("Reopen");
export const ReconnectedWhileTakingImages = reopenedWhileTaking("Reconnect");

let releaseKeys = () => {};
/** An editor, a view with nothing to write in, and a prompt, side by side between the tree and the details. */
export const PanesByKeys: StoryObj = {
  beforeEach: () => () => releaseKeys(),
  render: () => {
    releaseKeys();
    const lifetime = new AbortController();
    releaseKeys = () => lifetime.abort();
    const frame = shell();
    const row = element(
      "button",
      { type: "button", className: "button", ariaLabel: "Fixture tree" },
      "Sessions",
    );
    row.dataset.key = "session:fixture";
    frame.sidebar.append(row);
    const view = (name: string): Resource => ({ kind: "file", machine: "fixture", path: name });
    const fixture = content(frame, {
      key: "fixture.panes-by-keys",
      label: (resource) => ("path" in resource ? resource.path : resource.id),
      selected() {},
      async mount(resource, pane) {
        const name = "path" in resource ? resource.path : resource.id;
        pane.describes(true);
        pane.details.append(
          element(
            "button",
            { type: "button", className: "button", ariaLabel: "Fixture details" },
            "Details",
          ),
        );
        if (name === "stopped") {
          pane.center.append(element("p", {}, "Stopped"));
          return { close() {}, focus() {} };
        }
        const area = element("textarea", { ariaLabel: name });
        if (name === "editor") area.className = "text-editor-text";
        pane.center.append(area);
        return { close: () => area.remove(), focus: () => area.focus() };
      },
    });
    let layout = openResource(createLayout(), view("editor"), { tab: "t1", pane: "editor" });
    layout = splitPane(
      layout,
      "editor",
      "columns",
      { split: "s1", pane: "stopped" },
      view("stopped"),
    );
    layout = splitPane(
      layout,
      "stopped",
      "columns",
      { split: "s2", pane: "prompt" },
      view("prompt"),
    );
    fixture.replace(layout);
    bindKeys(frame, {
      waiting() {},
      move: (action) => fixture.navigate(action),
      enter: (action) => fixture.enter(action),
      signal: lifetime.signal,
    });
    return frame.element;
  },
};
/** A terminal running a program, and fields the same keys delete in. */
const endedByKeys = (bound?: KeyFile): StoryObj => ({
  beforeEach: () => () => releaseKeys(),
  render: () => {
    releaseKeys();
    const lifetime = new AbortController();
    useKeyFile(bound);
    releaseKeys = () => {
      lifetime.abort();
      useKeyFile(undefined);
    };
    const frame = shell();
    const field = element("input", { type: "text", ariaLabel: "filter", value: "some words" });
    frame.sidebar.append(field);
    const terminal = element("textarea", { ariaLabel: "terminal" });
    const told = element("output");
    frame.center.append(element("div", { className: "term-view" }, terminal), told);
    const endings = new Endings(
      ({ title, lost, go }, yes, area) =>
        askDialog({ title, body: lost, go }, yes, { action: "program.stop", area }),
      () => {},
    );
    bindKeys(frame, {
      waiting() {},
      stop: (_row, area) =>
        void endings.press({
          key: "terminal",
          area,
          end: async () => ({ title: "End zsh", lost: "make is still running.", go: "End anyway" }),
          force: async () => {
            told.textContent = "ended";
          },
        }),
      signal: lifetime.signal,
    });
    return frame.element;
  },
});
export const EndedByKeys = endedByKeys();
/** A terminal ended by keys the user bound: one in its own area, and a sequence. */
export const EndedByOwnKeys = endedByKeys({
  global: { "Ctrl+q e z": "program.stop" },
  areas: { terminal: { "Ctrl+x": "program.stop" } },
});
/** Two terminals asked about at once, as when both answered late. */
export const EndedTogether: StoryObj = {
  render: () => {
    const told = element("output");
    for (const name of ["first", "second"])
      askDialog(
        { title: `End the ${name}`, body: "make is still running.", go: "End anyway" },
        () => told.append(`${name} `),
        { action: "program.stop", area: "terminal" },
      );
    return told;
  },
};
export const TerminalInWindow: StoryObj = {
  render: () => {
    const frame = framed();
    const terminal: Resource = { kind: "terminal", machine: "fixture", id: "terminal-a" };
    const fixture = content(frame, {
      keep: { getItem: () => null, setItem() {} },
      key: "fixture.terminal",
      label: () => "Terminal A",
      selected() {},
      changed() {},
      async mount(_resource, pane) {
        const { terminalScreen } = await import("../src/terminal-screen.ts");
        const screen = terminalScreen(
          pane,
          "mac-studio",
          { id: "terminal-a", title: "zsh", cwd: "~/repo", running: true, cols: 80, rows: 24 },
          { recv: () => new Promise(() => {}), send: async () => {}, close() {} },
          async () => {},
        );
        return { close: () => screen.close(), focus: () => screen.focus() };
      },
    });
    fixture.replace(openResource(createLayout(), terminal, { tab: "t1", pane: "p1" }));
    return frame.element;
  },
};
/** A terminal opened over a prompt, over once `fixture-terminal-over` is told. */
export const TerminalEnding: StoryObj = {
  beforeEach: () => () => listing?.abort(),
  render: () => {
    listing?.abort();
    listing = new AbortController();
    const { signal } = listing;
    const frame = shell();
    const running = { id: "t", title: "zsh", cwd: "~/repo", running: true, cols: 80, rows: 24 };
    const terminal: Resource = { kind: "terminal", machine: "fixture", id: running.id };
    const fixture = content(frame, {
      key: "fixture.ending",
      label: (resource) => (resource.kind === "terminal" ? "zsh" : "Prompt"),
      selected() {},
      async mount(resource, pane) {
        if (resource.kind !== "terminal") {
          const input = element("textarea", { ariaLabel: "Fixture prompt" });
          pane.center.append(input);
          return { close: () => input.remove(), focus: () => input.focus() };
        }
        const { terminalScreen } = await import("../src/terminal-screen.ts");
        const screen = terminalScreen(
          pane,
          "fixture",
          running,
          { recv: () => new Promise(() => {}), send: async () => {}, close() {} },
          async () => {},
        );
        return { close: () => screen.close(), focus: () => screen.focus() };
      },
    });
    addEventListener("fixture-terminal-over", () => fixture.ended(terminal), { signal });
    const search = element("input", { ariaLabel: "Fixture search" });
    frame.sidebar.append(search);
    fixture.open({ kind: "draft", machine: "fixture", id: "draft" });
    setTimeout(() => fixture.open(terminal), 0);
    return frame.element;
  },
};
let listing: AbortController | undefined;
const overflowing = [
  "New session",
  "/Users/me/notebook/records/memos/01m9m14zrb-a-long-memo.md",
  "VM が vitro の状態ファイルへ書き込めない件",
  "Release checklist for the next version",
  "zsh — ~/ghq/github.com/example/project",
  "Refactor the link handshake",
  "Investigate flaky terminal resize",
  "README.md",
  "Draft the changelog",
  "Last tab",
];
/** More tabs than the row can show, the middle one selected. */
export const TabsOverflowing: StoryObj = {
  render: () => {
    const frame = framed();
    const fixture = content(frame, {
      keep: { getItem: () => null, setItem() {} },
      key: "fixture.overflow",
      label: (resource) => ("path" in resource ? resource.path : resource.id),
      selected() {},
      async mount() {
        return { close() {} };
      },
    });
    let layout = createLayout();
    overflowing.forEach((path, index) => {
      layout = openResource(
        layout,
        { kind: "file", machine: "fixture", path },
        { tab: `t${index}`, pane: `p${index}` },
      );
    });
    fixture.replace({ ...layout, active: "t4" });
    return frame.element;
  },
};
export const TabsStepByStep: StoryObj = {
  render: TabsAndSplits.render,
  play: async ({ canvasElement }) => {
    const click = (name: string) => {
      const button = [...canvasElement.querySelectorAll("button")].find(
        (one) => one.textContent === name,
      );
      if (!button) throw new Error(`no ${name}`);
      button.click();
    };
    const layout = () =>
      JSON.parse(canvasElement.querySelector(".layout-state")?.textContent || "{}") as {
        tabs?: { id: string; root: { kind: string; ratio?: number } }[];
        active?: string;
      };
    click("Reset layout");
    // The reset leaves t2 shown, after t1.
    click("Show last tab");
    if (layout().active !== "t1") throw new Error(`shows ${layout().active}`);
    click("Move tab right");
    if (
      layout()
        .tabs?.map((tab) => tab.id)
        .join() !== "t2,t1"
    )
      throw new Error(
        `tabs are ${layout()
          .tabs?.map((tab) => tab.id)
          .join()}`,
      );
    click("Split beside");
    click("Widen");
    const shown = layout().tabs?.find((tab) => tab.id === layout().active);
    if (shown?.root.kind !== "split" || shown.root.ratio !== 0.45)
      throw new Error(`the split is ${JSON.stringify(shown?.root)}`);
    click("Close tab");
    if (
      layout()
        .tabs?.map((tab) => tab.id)
        .join() !== "t2"
    )
      throw new Error(
        `left ${layout()
          .tabs?.map((tab) => tab.id)
          .join()}`,
      );
  },
};

/** A Chat with a conversation longer than its view. */
async function longConversation(): Promise<AdroitChat> {
  const { fakeConversation } = await import("./machine.ts");
  const chat = document.createElement("adroit-chat");
  chat.style.cssText = "height:100%;min-height:0;flex:1";
  chat.connection = fakeConversation([
    {
      sessionId: "s",
      update: {
        sessionUpdate: "agent_message_chunk",
        messageId: "long",
        content: {
          type: "text",
          text: Array.from(
            { length: 120 },
            (_, i) => `Paragraph ${i}: saved reading position.\n\n`,
          ).join(""),
        },
      },
    },
  ]);
  return chat;
}

/** A conversation beside a file, between the tree and the details. */
export const ConversationByKeys: StoryObj = {
  beforeEach: () => () => releaseKeys(),
  render: () => {
    releaseKeys();
    const lifetime = new AbortController();
    releaseKeys = () => lifetime.abort();
    const frame = shell();
    const fixture = content(frame, {
      key: "fixture.conversation-by-keys",
      label: (resource) => resource.kind,
      selected() {},
      async mount(resource, pane) {
        if (resource.kind !== "session") {
          const area = element("textarea", { ariaLabel: "editor", className: "text-editor-text" });
          pane.center.append(area);
          return { close: () => area.remove(), focus: () => area.focus() };
        }
        const chat = await longConversation();
        pane.center.append(chat);
        await chat.updateComplete;
        return {
          close() {
            chat.connection = null;
            chat.remove();
          },
          focus: () => chat.focusInput(),
        };
      },
    });
    fixture.replace(
      splitPane(
        openResource(
          createLayout(),
          { kind: "file", machine: "fixture", path: "editor" },
          { tab: "t1", pane: "editor" },
        ),
        "editor",
        "columns",
        { split: "s1", pane: "chat" },
        { kind: "session", machine: "fixture", id: "chat" },
      ),
    );
    bindKeys(frame, {
      waiting() {},
      move: (action) => fixture.navigate(action),
      enter: (action) => fixture.enter(action),
      signal: lifetime.signal,
    });
    return frame.element;
  },
};

let closeKeptChat = () => {};
export const KeptChat: StoryObj = {
  beforeEach: () => () => closeKeptChat(),
  render: () => {
    closeKeptChat();
    const frame = framed();
    const fixture = content(frame, {
      key: "fixture.kept-chat",
      label: (resource) => (resource.kind === "session" ? "Conversation" : "Other"),
      selected() {},
      async mount(resource, pane) {
        if (resource.kind !== "session") {
          pane.center.append(element("p", {}, "Another view"));
          return { close() {} };
        }
        const chat = await longConversation();
        pane.center.append(chat);
        await chat.updateComplete;
        return {
          close() {
            chat.connection = null;
            chat.remove();
          },
        };
      },
    });
    fixture.replace(
      openResource(
        openResource(
          createLayout(),
          { kind: "session", machine: "fixture", id: "chat" },
          { tab: "t1", pane: "p1" },
        ),
        { kind: "file", machine: "fixture", path: "other.txt" },
        { tab: "t2", pane: "p2" },
      ),
    );
    fixture.select(0);
    closeKeptChat = () => fixture.disconnect();
    return frame.element;
  },
};

export const FileOpenedFromAnotherSession: StoryObj = {
  render: () => {
    const frame = shell();
    const fixture = content(frame, {
      key: "fixture.file",
      label: () => "a.ts",
      selected() {},
      async mount(resource, pane) {
        const told = element("output");
        const opened = (shown: Resource) => {
          told.textContent = (shown.kind === "file" && shown.from) || "none";
        };
        opened(resource);
        pane.center.append(told);
        return { close() {}, opened };
      },
    });
    const file = { kind: "file", machine: "fixture", path: "a.ts" } as const;
    for (const from of [undefined, "session-a", "session-b"]) {
      const button = element("button", { type: "button", className: "button" }, `From ${from}`);
      button.addEventListener("click", () => fixture.open(from ? { ...file, from } : file));
      frame.sidebar.append(button);
    }
    return frame.element;
  },
  play: async ({ canvas, canvasElement }) => {
    const told = () => [...canvasElement.querySelectorAll("output")].map((one) => one.textContent);
    for (const [from, shown] of [
      ["undefined", "none"],
      ["session-a", "session-a"],
      ["session-b", "session-b"],
      ["session-a", "session-a"],
    ]) {
      canvas.getByRole("button", { name: `From ${from}` }).click();
      await waitFor(() => expect(told()).toEqual([shown]));
    }
  },
};

function previewed(name: string, text: string, mimeType: string): StoryObj {
  return {
    render: () => {
      const frame = framed();
      inWindow(
        frame,
        { kind: "file", machine: "mac-studio", path: `${ROOT}/${name}` },
        name,
        () => undefined,
        fakeFileStreams(text, mimeType),
      );
      return frame.element;
    },
  };
}
export const MarkdownPreviewed = previewed("README.md", README, "text/markdown");
export const ImagePreviewed = previewed(
  "shot.svg",
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="teal"/></svg>',
  "image/svg+xml",
);
