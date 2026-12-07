import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { chooseFolder } from "../src/folder-dialog.ts";
import { pairScreen } from "../src/pair-screen.ts";
import { editSettings } from "../src/settings-dialog.ts";
import { showView } from "../src/view-dialog.ts";
import { viewed } from "../src/added-view.ts";
import { ROOT, SESSIONS } from "./machine.ts";

const meta: Meta = { title: "Screens" };
export default meta;

export const Pairing: StoryObj = { render: () => pairScreen("7K4-Q9P") };
export const PairingFromItsAddress: StoryObj = { render: () => pairScreen(undefined) };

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

export const ExtensionSettings: StoryObj = {
  render: () => {
    editSettings(async (request) =>
      request.op === "list"
        ? {
            op: "listed",
            extensions: [
              {
                id: "adroit.resources",
                settings: [
                  { key: "every", title: "Seconds between readings", type: "number", value: 5 },
                  { key: "unit", title: "Unit", type: "choice", of: ["GB", "GiB"], value: "GB" },
                ],
              },
              {
                id: "example.disk",
                settings: [
                  { key: "hidden", title: "Count hidden folders", type: "boolean", value: true },
                ],
              },
            ],
          }
        : { op: "set" },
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
