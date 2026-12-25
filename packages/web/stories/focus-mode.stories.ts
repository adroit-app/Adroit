import type { Meta, StoryObj } from "@storybook/web-components-vite";
import {
  neovimPrompt,
  type NeovimMode,
  type NeovimNotice,
} from "@adroit-app/chat-ui/prompt-neovim";
import { draftConnection } from "../src/draft-connection.ts";
import { element } from "../src/dom.ts";
import { useKeyFile } from "../src/keys.ts";
import { bindKeys } from "../src/page-keys.ts";
import { shell } from "../src/shell.ts";

const meta: Meta = { title: "Focus Mode" };
export default meta;
let cleanup = () => {};

export const FocusedEditor: StoryObj = {
  beforeEach: () => () => cleanup(),
  render: () => {
    cleanup();
    const lifetime = new AbortController();
    let closePrompt: (() => Promise<string>) | undefined;
    cleanup = () => {
      lifetime.abort();
      useKeyFile(undefined);
      void closePrompt?.();
    };
    const frame = shell();
    frame.sidebar.append(
      element("button", {
        type: "button",
        className: "button",
        ariaLabel: "Fixture tree",
        textContent: "Sessions",
      }),
    );
    frame.details.append(
      element("button", {
        type: "button",
        className: "button",
        ariaLabel: "Fixture details",
        textContent: "Details",
      }),
    );
    frame.describes(true);
    const chat = document.createElement("adroit-chat");
    chat.tabIndex = 0;
    chat.setAttribute("aria-label", "Fixture conversation");
    chat.connection = draftConnection(async () => undefined);
    frame.center.append(chat);
    const told: string[] = [];
    const tell = (what: string) => {
      told.push(what);
      frame.element.dataset.told = told.join(" ");
    };
    bindKeys(frame, {
      waiting() {},
      zoom: (step) => tell(`zoom:${step}`),
      signal: lifetime.signal,
    });
    const handlers = new Set<(notice: NeovimNotice) => void>();
    let editor = "";
    const draw = (mode: NeovimMode) => {
      for (const hear of handlers) {
        hear({
          notice: "changed",
          editor,
          text: "Prompt in Neovim",
          caret: 0,
          anchor: mode === "visual" ? 6 : 0,
          inserting: mode === "insert",
        });
        hear({
          notice: "draw",
          editor,
          mode,
          lines: [{ text: "Prompt in Neovim", cells: [..."Prompt in Neovim"] }],
          cursor: { line: 0, column: 0 },
          popup: null,
          cmdline: null,
          message: null,
        });
      }
    };
    window.addEventListener(
      "fixture-mode",
      (event) => draw((event as CustomEvent<NeovimMode>).detail),
      { signal: lifetime.signal },
    );
    window.addEventListener(
      "fixture-key-off",
      (event) =>
        useKeyFile({ global: { [(event as CustomEvent<string>).detail]: "none" }, areas: {} }),
      { signal: lifetime.signal },
    );
    void neovimPrompt({
      async ask(request) {
        if (request.op === "open") {
          editor = request.editor;
          draw("normal");
        }
        if (request.op === "keys") tell(`neovim:${request.keys}`);
        if (request.op === "close") return { text: "Prompt in Neovim" };
        return {};
      },
      listen(hear) {
        handlers.add(hear);
        return () => handlers.delete(hear);
      },
    }).then(async (prompt) => {
      closePrompt = () => prompt.close();
      if (lifetime.signal.aborted) {
        await prompt.close();
        return;
      }
      chat.promptInput = prompt;
      await chat.updateComplete;
      frame.element.dataset.modeReady = "true";
    });
    return frame.element;
  },
};
