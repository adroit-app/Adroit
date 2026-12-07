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
        as: "markdown",
        markdown:
          "**alice** opened this 2 days ago\n\nThe login fails when the token has expired.\n\n---\n\n**bob** approved\n\n> Looks good.",
      }),
      { label: "Start a session on it", act() {} },
    );
    return document.createElement("div");
  },
};
