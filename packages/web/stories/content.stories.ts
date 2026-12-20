import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, waitFor } from "storybook/test";
import { content } from "../src/content.ts";
import { element } from "../src/dom.ts";
import {
  createLayout,
  openResource,
  parseLayout,
  type Resource,
  serializeLayout,
} from "../src/layout.ts";
import { machineView } from "../src/machine-view.ts";
import { shell } from "../src/shell.ts";
import { ADDED } from "./machine.ts";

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
      const button = element("button", { type: "button" }, name);
      button.addEventListener("click", run);
      frame.sidebar.append(button);
    }
    reset();
    frame.element.append(state);
    frame.element.dataset.layoutReady = "true";
    return frame.element;
  },
};
export const TerminalInWindow: StoryObj = {
  render: () => {
    const frame = shell();
    machineView(
      frame,
      "fixture",
      async () => ({ op: "done" }),
      () => {},
      () => {},
    ).update(ADDED);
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
          "fixture",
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
    const frame = shell();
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

let closeKeptChat = () => {};
export const KeptChat: StoryObj = {
  beforeEach: () => () => closeKeptChat(),
  render: () => {
    closeKeptChat();
    const frame = shell();
    const fixture = content(frame, {
      key: "fixture.kept-chat",
      label: (resource) => (resource.kind === "session" ? "Conversation" : "Other"),
      selected() {},
      async mount(resource, pane) {
        if (resource.kind !== "session") {
          pane.center.append(element("p", {}, "Another view"));
          return { close() {} };
        }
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
      const button = element("button", { type: "button" }, `From ${from}`);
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
