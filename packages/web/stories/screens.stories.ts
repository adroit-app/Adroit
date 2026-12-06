import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { chooseFolder } from "../src/folder-dialog.ts";
import { pairScreen } from "../src/pair-screen.ts";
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
