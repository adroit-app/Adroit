import "@adroit-app/chat-ui";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { content } from "../src/content.ts";
import type { Digest } from "../src/digest.ts";
import { element } from "../src/dom.ts";
import { createLayout, openResource } from "../src/layout.ts";
import type { PanelComponent } from "../src/panel.ts";
import { sessionScreen } from "../src/session-screen.ts";
import { shell } from "../src/shell.ts";
import type { Tree } from "../src/timeline.ts";
import { fakeFind, fakeWork, SESSIONS } from "./machine.ts";

const meta: Meta = { title: "Details Layout" };
export default meta;

const digest: Digest = {
  model: "Codex",
  context: { used: 249000, size: 475000, share: 249000 / 475000, cost: null },
  waiting: null,
  prompts: [],
  links: [],
  images: [
    {
      id: "image",
      mimeType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAYAAAChS3wfAAAAeklEQVR4nO3QMREAIBDAsDeJJvxhCGRkoEP2Xmftc382OkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAK0BOkBrgA7QGqADtAboAO0BcI4d4Rvv3uAAAAAASUVORK5CYII=",
    },
  ],
  subagents: [],
  background: [],
};

function goal(id: string): Tree {
  const tree: Tree = {
    task: {
      id,
      parent: null,
      title: `A goal with enough detail to scroll: ${id}`,
      status: "in_progress",
      weight: 1,
      description: null,
      note: null,
    },
    status: "in_progress",
    progress: { completed: 0, in_progress: 1, blocked: 0, pending: 0 },
    leaves: 1,
    leaves_done: 0,
    started_ms: Date.now() - 120000,
    ended_ms: null,
    history: [],
    children: [],
  };
  const step: Tree = {
    ...tree,
    task: { ...tree.task, id: `${id}-step`, parent: id, title: `The step of ${id}` },
  };
  const said =
    id === "0"
      ? {}
      : { description: "Keep the old hosts working.", note: "One host is left to check." };
  return { ...tree, task: { ...tree.task, ...said }, children: [step] };
}

function fixture(
  hiddenMeters = false,
  components: PanelComponent[] = ["facts", "timeline", "images"],
  held: Digest = digest,
): HTMLElement {
  const frame = shell();
  frame.element.dataset.detailsFixture = "true";
  localStorage.setItem(
    "adroit.panel",
    JSON.stringify({
      ...(hiddenMeters ? { version: 2 } : {}),
      tabs: [
        {
          title: "Overview",
          icon: null,
          components: components.map((component) => ({ component })),
        },
      ],
      foot: [],
    }),
  );
  const session = SESSIONS[0];
  if (!session) throw new Error("missing fixture session");
  const panes = content(frame, {
    key: "details-layout-fixture",
    keep: { getItem: () => null, setItem() {} },
    label: () => "Session",
    selected() {},
    async mount(_resource, pane) {
      const screen = sessionScreen(pane, "fixture", {
        session,
        chat: Object.assign(element("div"), { imageActions: { openWithApp: async () => {} } }),
        conversation: (seen) => {
          seen(held);
          return () => {};
        },
        timeline: async () => Array.from({ length: 8 }, (_, at) => goal(String(at))),
        requests: async () => ({
          settings: { enabled: true, requests: true },
          opened_by: null,
          requesters: [],
        }),
        relays: async () => ({ proposals: [], next: null, pending: 0 }),
        correspondence: async () => ({ messages: [], next: null }),
        work: fakeWork,
        find: fakeFind,
        openFile: () => {
          throw new Error("not opened");
        },
        run: async () => ({ op: "done" }),
        show() {},
      });
      return { close: () => screen.close(), active: (on) => screen.active?.(on) };
    },
  });
  panes.replace(
    openResource(
      createLayout(),
      { kind: "session", machine: "fixture", id: session.id },
      { tab: "t1", pane: "p1" },
    ),
  );
  frame.element.addEventListener("fixture-content", (event) => {
    if (!(event instanceof CustomEvent)) return;
    if (event.detail) panes.show();
    else panes.hide();
  });
  return frame.element;
}

export const MixedInPane: StoryObj = { render: () => fixture() };
export const HiddenMeters: StoryObj = { render: () => fixture(true) };
export const ShortLists: StoryObj = {
  render: () => fixture(true, ["requests", "relays", "correspondence", "added", "images"]),
};

const square = (color: string) => {
  const canvas = element("canvas", { width: 320, height: 200 });
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas to draw on");
  context.fillStyle = color;
  context.fillRect(0, 0, 320, 200);
  return canvas.toDataURL("image/png").replace("data:image/png;base64,", "");
};
export const SeveralImages: StoryObj = {
  render: () =>
    fixture(true, ["images"], {
      ...digest,
      images: [
        { id: "first", mimeType: "image/png", data: square("teal") },
        { id: "unshown", mimeType: "image/svg+xml", data: "" },
        { id: "second", mimeType: "image/png", data: square("tomato") },
      ],
    }),
};
