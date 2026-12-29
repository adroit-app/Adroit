import "@adroit-app/chat-ui";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, waitFor } from "storybook/test";
import type { RunCommand } from "../src/added-view.ts";
import { content } from "../src/content.ts";
import type { Digest } from "../src/digest.ts";
import { element } from "../src/dom.ts";
import { createLayout, openResource, panes as panesOf, type Resource } from "../src/layout.ts";
import { bindKeys } from "../src/page-keys.ts";
import type { PanelComponent } from "../src/panel.ts";
import { sessionScreen } from "../src/session-screen.ts";
import type { Session } from "../src/sessions.ts";
import type { Tree } from "../src/timeline.ts";
import { fakeFind, fakeWork, SESSIONS } from "./machine.ts";
import { framed } from "./window.ts";

const meta: Meta = { title: "Details Layout" };
export default meta;

const digest: Digest = {
  model: "Codex",
  context: { used: 249000, size: 475000, share: 249000 / 475000, cost: null },
  doing: null,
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
  work: [],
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
  components: PanelComponent[] = ["status", "timeline", "images"],
  held: Digest = digest,
  run: RunCommand = async () => ({ op: "done" }),
  stands: Partial<Session> = {},
): HTMLElement {
  const frame = framed({ shown: "s-wait" });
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
  const [first] = SESSIONS;
  if (!first) throw new Error("missing fixture session");
  const session: Session = { ...first, ...stands };
  const prompt = element("textarea", { ariaLabel: "Prompt" });
  const panes = content(frame, {
    key: "details-layout-fixture",
    keep: { getItem: () => null, setItem() {} },
    label: () => "Session",
    selected() {},
    async mount(_resource, pane) {
      const screen = sessionScreen(pane, "mac-studio", {
        session,
        chat: Object.assign(element("div", {}, prompt), {
          imageActions: { openWithApp: async () => {} },
          focusInput: () => prompt.focus(),
        }),
        conversation: (seen) => {
          seen(held);
          return () => {};
        },
        timeline: async () => Array.from({ length: 8 }, (_, at) => goal(String(at))),
        work: fakeWork,
        find: fakeFind,
        openFile: () => {
          throw new Error("not opened");
        },
        run: (_subject, ...command) => run(...command),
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

let releaseFiles = () => {};
/** The files of a session, each opened in place of its conversation or in a tab of its own. */
export const FilesBesideSession: StoryObj = {
  beforeEach: () => () => releaseFiles(),
  render: () => {
    releaseFiles();
    const lifetime = new AbortController();
    const frame = framed({ shown: "s-wait" });
    localStorage.setItem(
      "adroit.panel",
      JSON.stringify({
        tabs: [{ title: "Files", icon: null, components: [{ component: "files" }] }],
        foot: [],
      }),
    );
    const session = SESSIONS[0];
    if (!session) throw new Error("missing fixture session");
    const shown = element("output", { className: "layout-shown" });
    const values = new Map<string, string>();
    const named = (resource: Resource) =>
      "path" in resource ? (resource.path.split("/").at(-1) ?? "") : "session";
    const made = () =>
      content(frame, {
        key: "files-beside-session",
        keep: {
          getItem: (key) => values.get(key) ?? null,
          setItem: (key, value) => void values.set(key, value),
        },
        label: named,
        selected() {},
        changed(layout) {
          shown.textContent = layout.tabs
            .map(
              (tab) =>
                (tab.id === layout.active ? "*" : "") +
                panesOf(tab.root)
                  .map((pane) => named(pane.resource))
                  .join("+"),
            )
            .join(" ");
        },
        async mount(resource, pane) {
          if (resource.kind === "file") {
            const back = element(
              "button",
              { type: "button", className: "button" },
              "Back to the session",
            );
            back.addEventListener("click", () =>
              panes.back(pane.center, { kind: "session", machine: "fixture", id: session.id }),
            );
            pane.center.append(element("p", {}, resource.path), back);
            pane.describes(false);
            return { close() {} };
          }
          const written = element("textarea", { ariaLabel: "Prompt" });
          const screen = sessionScreen(pane, "mac-studio", {
            session,
            chat: Object.assign(element("div", {}, written), { imageActions: null }),
            conversation: () => () => {},
            timeline: async () => [],
            work: fakeWork,
            find: fakeFind,
            openFile: () => {
              throw new Error("not opened");
            },
            showFile: (path, where) =>
              panes.open({ kind: "file", machine: "fixture", path, from: session.id }, where),
            run: async () => ({ op: "done" }),
            show() {},
          });
          return { close: () => screen.close(), active: (on, seen = on) => screen.active?.(seen) };
        },
      });
    let panes = made();
    panes.replace(
      openResource(
        createLayout(),
        { kind: "session", machine: "fixture", id: session.id },
        { tab: "t1", pane: "p1" },
      ),
    );
    const again = element(
      "button",
      { type: "button", className: "button" },
      "Read the layout back",
    );
    again.addEventListener("click", () => {
      panes.close();
      frame.details.replaceChildren();
      panes = made();
      panes.show();
    });
    const leave = element("button", { type: "button", className: "button" }, "Close the pane");
    leave.addEventListener("click", () => panes.closePane());
    frame.sidebar.append(again, leave);
    bindKeys(frame, { waiting() {}, signal: lifetime.signal });
    releaseFiles = () => {
      lifetime.abort();
      panes.disconnect();
    };
    frame.element.append(shown);
    return frame.element;
  },
};

export const MixedInPane: StoryObj = { render: () => fixture() };
export const HiddenMeters: StoryObj = { render: () => fixture(true) };
export const ShortLists: StoryObj = {
  render: () => fixture(true, ["prompts", "links", "running", "images"]),
};
export const OverviewWithNoLinks: StoryObj = {
  render: () => fixture(true, ["status", "links"]),
};

/** A child whose answer ended by asking: its parent is to answer, and the user can from here. */
export const AsksItsParentInWords: StoryObj = {
  render: () =>
    fixture(
      true,
      ["status"],
      {
        ...digest,
        model: "Opus 5.6 with a long name",
        prompts: [
          {
            id: "p",
            text: "Publish the rule",
            at: null,
            images: [],
            outcome: "ended",
            takenIn: false,
            startedAt: Date.now() - 600_000,
            took: 60_000,
            failure: null,
            answer: "The checks pass.\n\nShall I push it to main?",
            files: [],
          },
        ],
      },
      undefined,
      {
        state: "idle",
        waiting: false,
        ending: "asked",
        parent: { code: "p4rt", present: true },
      },
    ),
  play: async ({ canvasElement }) => {
    const ask = await waitFor(() => {
      const found = canvasElement.querySelector<HTMLElement>(".session-status-ask");
      if (!found) throw new Error("the question is not drawn as one");
      return found;
    });
    expect(ask.textContent).toContain("Asks its parent");
    expect(ask.textContent).toContain("Shall I push it to main?");
    ask.querySelector("button")?.click();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Prompt");
  },
};

/** What is open on GitHub, read again by the icon on a heading, which takes a while. */
export const OpenOnGitHub: StoryObj = {
  render: () =>
    fixture(
      true,
      ["extension:adroit.github/pulls", "extension:adroit.github/issues"],
      digest,
      (_extension, id) =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve(
                id === "refresh"
                  ? { op: "done" }
                  : { op: "refused", reason: "This story opens nothing" },
              ),
            2500,
          ),
        ),
    ),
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
