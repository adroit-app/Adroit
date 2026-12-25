import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, waitFor } from "storybook/test";
import { viewed } from "../src/added-view.ts";
import { showContextMenu } from "../src/context-menu.ts";
import { chooseFolder } from "../src/folder-dialog.ts";
import { showKeyList } from "../src/key-list.ts";
import { ACTIONS, does, keysIn, keysOf } from "../src/keys.ts";
import { pairScreen } from "../src/pair-screen.ts";
import { type PickerRow, type PickerSources, pickable } from "../src/picker.ts";
import { showPicker } from "../src/picker-dialog.ts";
import { entryAction, entryIcon, rowEntries } from "../src/row-menu.ts";
import { showView } from "../src/view-dialog.ts";
import { ROOT, SESSIONS } from "./machine.ts";

const meta: Meta = { title: "Screens" };
export default meta;

export const Pairing: StoryObj = { render: () => pairScreen("7K4-Q9P") };
export const PairingFromItsAddress: StoryObj = { render: () => pairScreen(undefined) };

export const KeyList: StoryObj = {
  render: () => {
    showKeyList("content");
    return document.createElement("div");
  },
};

const PICKED: PickerSources = {
  places: [
    {
      key: "here",
      name: "studio",
      home: "/Users/me",
      sessions: SESSIONS,
      programs: [
        {
          id: "dev",
          title: null,
          name: "Dev server",
          program: "bun",
          cwd: ROOT,
          running: true,
          rows: 24,
          cols: 80,
          host: "here",
          resource: { kind: "terminal", machine: "here", id: "dev" },
        },
      ],
      folders: [ROOT, "/Users/me/src/adroit-chat", "/Users/me/src/arto"],
    },
    {
      key: "far",
      name: "mini",
      home: "/Users/me",
      sessions: [],
      programs: [],
      folders: ["/Users/me/src/adroit-chat"],
    },
  ],
  files: {
    place: "here",
    root: ROOT,
    paths: ["packages/chat/src/chat.ts", "packages/web/src/picker.ts", "README.md"],
  },
  actions: ACTIONS.filter(pickable).map((action) => {
    const keys = keysOf(action);
    return { action, does: does(action), ...(keys === undefined ? {} : { keys }) };
  }),
  visited: [],
};

/** The picker over what a machine has, with `typed` in its field. */
function picking(
  typed = "",
  chosen: (row: PickerRow) => void = () => {},
  arriving?: Promise<PickerSources>,
): HTMLElement {
  let sources = arriving
    ? {
        ...PICKED,
        places: PICKED.places.map((one) => ({ ...one, home: null, sessions: [], folders: [] })),
      }
    : PICKED;
  showPicker({
    sources: () => sources,
    async load() {
      if (arriving) sources = await arriving;
      return { truncated: false };
    },
    list: async (path) => ({
      op: "listed",
      path,
      entries: ["adroit-chat", "arto", "next-Adroit"].map((name) => ({ name, directory: true })),
      truncated: false,
    }),
    repositories: async () => ({ handled: false, choices: [], truncated: false }),
    browse() {},
    async scratch() {},
    async clone() {},
    choose: chosen,
    async terminal() {},
    closed() {},
  });
  const input = document.querySelector<HTMLInputElement>(".picker-input");
  if (input && typed) {
    input.value = typed;
    input.dispatchEvent(new Event("input"));
  }
  return document.createElement("div");
}

export const Picker: StoryObj = { render: () => picking() };

export const PickerMatches: StoryObj = { render: () => picking("chat") };

export const PickerActions: StoryObj = { render: () => picking("> pane") };

export const PickerPath: StoryObj = {
  render: () => picking("~/src/a"),
  play: async () => {
    const input = document.querySelector<HTMLInputElement>(".picker-input");
    if (!input) throw new Error("no picker to type in");
    const titles = () =>
      [...document.querySelectorAll(".picker-name")].map((name) => name.textContent);
    await waitFor(() => expect(titles()).toEqual(["adroit-chat", "arto"]));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(input.value).toBe("~/src/adroit-chat/");
  },
};

let enteredRow: PickerRow | undefined;
let tellPicked = () => {};
export const PickerOpensAtOnce: StoryObj = {
  render: () => {
    enteredRow = undefined;
    return picking("arto", (row) => {
      enteredRow = row;
    });
  },
  play: async () => {
    const input = document.querySelector<HTMLInputElement>(".picker-input");
    input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(enteredRow).toMatchObject({ kind: "folder", cwd: "/Users/me/src/arto" });
  },
};

/** Enter pressed before the machine told its folders opens the one it then tells. */
export const PickerOpensWhatArrives: StoryObj = {
  render: () => {
    enteredRow = undefined;
    const arriving = new Promise<PickerSources>((resolve) => {
      tellPicked = () => resolve(PICKED);
    });
    return picking(
      "arto",
      (row) => {
        enteredRow = row;
      },
      arriving,
    );
  },
  play: async () => {
    const input = document.querySelector<HTMLInputElement>(".picker-input");
    input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(enteredRow).toBeUndefined();
    tellPicked();
    await waitFor(() => expect(enteredRow).toMatchObject({ cwd: "/Users/me/src/arto" }));
  },
};

/** A path from ~ typed before the machine told where that is goes on once it does. */
export const PickerPathBeforeHome: StoryObj = {
  render: () =>
    picking(
      "~/src/",
      undefined,
      new Promise((resolve) => {
        tellPicked = () => resolve(PICKED);
      }),
    ),
  play: async () => {
    const listed = () => document.querySelectorAll(".picker-option").length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(listed()).toBe(0);
    tellPicked();
    await waitFor(() => expect(listed()).toBeGreaterThan(3));
  },
};

export const ChoosingAFolder: StoryObj = {
  render: () => {
    void chooseFolder(
      {
        list: async (path) => ({
          op: "listed",
          path: path ?? ROOT,
          parent: "/Users/me/src",
          entries: ["crates", "docs", "packages", "scripts"].map((name) => ({
            name,
            directory: true,
          })),
          truncated: false,
        }),
        sessions: SESSIONS,
        repositories: async () => ["/Users/me/src/adroit-chat", "/Users/me/src/acp-adapter", ROOT],
      },
      ROOT,
    );
    return document.createElement("div");
  },
};

export const AnsweredView: StoryObj = {
  render: () => {
    showView(
      "#12 Fix the login",
      viewed({
        as: "sections",
        sections: [
          {
            title: "open · fix-login → main",
            view: { as: "markdown", markdown: "[Open on GitHub](https://github.com/o/r/pull/12)" },
          },
          {
            title: "alice opened",
            text: "2026-12-06 09:12 UTC",
            view: { as: "markdown", markdown: "The login fails when the token has expired." },
          },
          {
            title: "bob approved",
            text: "2026-12-07 10:02 UTC",
            view: { as: "markdown", markdown: "> Looks good." },
          },
          {
            title: "Checks",
            text: "1 failed, 1 passed",
            view: {
              as: "tree",
              items: [
                {
                  label: "ci / test (macos)",
                  text: "GitHub Actions",
                  link: "https://github.com/o/r/actions/runs/1",
                  mark: { icon: "x", tone: "fail", title: "failed" },
                },
                {
                  label: "ci / test (linux)",
                  text: "GitHub Actions",
                  mark: { icon: "check", tone: "ok", title: "passed" },
                },
              ],
            },
          },
          {
            title: "Files",
            text: "1 file, +2 −1",
            view: {
              as: "sections",
              sections: [
                {
                  title: "modified src/login.rs",
                  text: "+2 −1",
                  folded: false,
                  view: {
                    as: "diff",
                    patch:
                      "@@ -10,3 +10,4 @@\n fn login() {\n-    let token = read();\n+    let token = read()?;\n+    refresh(&token)?;\n }",
                  },
                },
              ],
            },
          },
        ],
      }),
      { label: "Start a session on it", act() {} },
    );
    return document.createElement("div");
  },
};

export const PhoneSessionMenu: StoryObj = {
  render: () => {
    const button = document.createElement("button");
    button.className = "button";
    button.textContent = "Session menu";
    button.addEventListener("click", () => {
      showContextMenu(
        0,
        480,
        rowEntries({ kind: "session", name: "Session" }).map((entry) => {
          const action = entryAction(entry);
          const keys = action && keysIn(action, "tree");
          return {
            ...(keys === undefined ? {} : { keys }),
            label: entry.label,
            icon: entryIcon(entry),
            apart: entry.apart,
            run() {},
          };
        }),
      );
    });
    return button;
  },
};
