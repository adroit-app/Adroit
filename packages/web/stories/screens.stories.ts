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

const HELD: Record<string, string[]> = {
  "/Users/me": ["Documents", "src", ".config"],
  "/Users/me/src": ["acp-adapter", "adroit-chat", "arto", "next-Adroit"],
  [ROOT]: ["crates", "docs", "packages", "scripts"],
};
let chosenFolder: string | null | undefined;

/** The folder chooser from `from`; a listing waits for `answered`. */
function choosing(from: string, answered: Promise<void> = Promise.resolve()): HTMLElement {
  chosenFolder = undefined;
  void chooseFolder(
    {
      sessions: SESSIONS,
      places: async () => ({
        roots: ["/Users/me/src"],
        folders: ["/Users/me/src/arto"],
        repositories: ["/Users/me/src/adroit-chat", "/Users/me/src/acp-adapter", ROOT],
        truncated: false,
      }),
      list: async (path) => {
        if (path !== null) await answered;
        const at = path ?? "/Users/me";
        const held = HELD[at];
        if (!held) return { op: "refused", reason: `${at}: No such file or directory` };
        return {
          op: "listed",
          path: at,
          entries: held.map((name) => ({ name, directory: true })),
          truncated: false,
        };
      },
    },
    from,
    "The folder to add as a workspace",
  ).then((folder) => {
    chosenFolder = folder;
  });
  return document.createElement("div");
}

function chooserInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(".picker-input");
  if (!input) throw new Error("no folder chooser to type in");
  return input;
}
function press(key: string, more: KeyboardEventInit = {}): void {
  chooserInput().dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }),
  );
}
function typeIn(text: string): void {
  chooserInput().value = text;
  chooserInput().dispatchEvent(new Event("input"));
}
const offeredFolders = () =>
  [...document.querySelectorAll(".picker-name")].map((name) => name.textContent);
const selectedFolder = () =>
  document.querySelector('[role="option"][aria-selected="true"] .picker-name')?.textContent;

export const ChoosingAFolder: StoryObj = { render: () => choosing("") };

export const ChoosingAFolderByName: StoryObj = {
  render: () => choosing(""),
  play: async () => {
    await waitFor(() => expect(offeredFolders()).toContain("acp-adapter"));
    expect(document.activeElement).toBe(chooserInput());
    typeIn("a");
    const [, second] = offeredFolders();
    press("ArrowDown");
    expect(selectedFolder()).toBe(second);
    typeIn("acp");
    expect(offeredFolders()).toEqual(["acp-adapter"]);
    press("Enter");
    await waitFor(() => expect(chosenFolder).toBe("/Users/me/src/acp-adapter"));
    expect(document.querySelector("dialog[open]")).toBeNull();
  },
};

export const ChoosingAFolderByPath: StoryObj = {
  render: () => choosing(ROOT),
  play: async () => {
    await waitFor(() => expect(offeredFolders()).toContain("crates"));
    press("Tab", { shiftKey: true });
    await waitFor(() => expect(offeredFolders()).toContain("arto"));
    expect(chooserInput().value).toBe("~/src/");
    expect(selectedFolder()).toBe("next-Adroit");
    press("Tab");
    await waitFor(() => expect(offeredFolders()).toContain("docs"));
    expect(chooserInput().value).toBe("~/src/next-Adroit/");
    typeIn("~/src/next-Adroit/d");
    expect(offeredFolders()).toEqual(["docs"]);
  },
};

let answerListing = () => {};
/** Enter pressed before the machine listed the folder chooses what it then tells. */
export const ChoosingAFolderBeforeItIsListed: StoryObj = {
  render: () =>
    choosing(
      "",
      new Promise((resolve) => {
        answerListing = resolve;
      }),
    ),
  play: async () => {
    await waitFor(() => expect(offeredFolders()).toContain("arto"));
    typeIn("~/Doc");
    press("Enter");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(chosenFolder).toBeUndefined();
    answerListing();
    await waitFor(() => expect(chosenFolder).toBe("/Users/me/Documents"));
  },
};

/** A path that names no folder yet is gone on from as it was written. */
export const ChoosingAFolderFromAPartOfItsName: StoryObj = {
  render: () => choosing("/Users/me/src/ar"),
  play: async () => {
    await waitFor(() => expect(offeredFolders()).toEqual(["arto"]));
    expect(chooserInput().value).toBe("/Users/me/src/ar");
    press("Escape");
    await waitFor(() => expect(chosenFolder).toBeNull());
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
