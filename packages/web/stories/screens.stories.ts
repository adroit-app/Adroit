import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { viewed } from "../src/added-view.ts";
import { showContextMenu } from "../src/context-menu.ts";
import { chooseFolder } from "../src/folder-dialog.ts";
import { showKeyList } from "../src/key-list.ts";
import { keysIn } from "../src/keys.ts";
import { pairScreen } from "../src/pair-screen.ts";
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

export const Picker: StoryObj = {
  render: () => {
    showPicker({
      sessions: () => SESSIONS,
      folders: async () => ({ paths: [ROOT], truncated: false }),
      repositories: async () => ({ handled: false, choices: [], truncated: false }),
      browse() {},
      async scratch() {},
      async clone() {},
      choose() {},
      async terminal() {},
      closed() {},
    });
    return document.createElement("div");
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
