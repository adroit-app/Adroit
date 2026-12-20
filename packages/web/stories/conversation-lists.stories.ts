import { type ChatState, type Entry, initialState, type TurnEntry } from "@adroit-app/chat-core";
import type { Files } from "@arto-app/markdown/wasm";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { askedPrompts } from "../src/asked-prompts.ts";
import { conversationLinks } from "../src/conversation-links.ts";
import { element } from "../src/dom.ts";
import { draftScreen } from "../src/draft.ts";
import { linksView } from "../src/links-view.ts";
import { keepMarkdownImages, keptMarkdownImages } from "../src/markdown-images.ts";
import { promptsView } from "../src/prompts-view.ts";
import { shell } from "../src/shell.ts";
import { pressRowAct } from "./row-act.ts";

const meta: Meta = { title: "Conversation lists" };
export default meta;

const MINUTE = 60_000;
const text = (text: string) => ({ type: "text" as const, text });

function conversation(now: number): ChatState {
  const asked = (id: string, said: string, ago: number, image = false): Entry => ({
    kind: "user",
    id,
    content: [
      text(said),
      ...(image ? [{ type: "image" as const, mimeType: "image/png", data: "AAAA" }] : []),
    ],
    at: { time: now - ago, agent: true },
  });
  const turn = (id: string, ago: number, took: number, over: Partial<TurnEntry> = {}): Entry => ({
    kind: "turn",
    id,
    outcome: "ended",
    stopReason: null,
    usage: null,
    error: null,
    thinkingTokens: null,
    times: { startedAt: now - ago, endedAt: now - ago + took, agent: true },
    ...over,
  });
  const said = (id: string, words: string): Entry => ({
    kind: "agent",
    id,
    content: [text(words)],
  });
  const edited = (id: string, path: string, patch: string): Entry => ({
    kind: "tool",
    id,
    title: `Edit ${path}`,
    name: null,
    toolKind: "edit",
    status: "completed",
    content: [
      {
        type: "diff",
        changes: [{ operation: "modify", path }],
        patch: { format: "git_patch", text: patch },
      },
    ],
    locations: [],
    rawInput: null,
    rawOutput: null,
  });
  return {
    ...initialState("main"),
    entries: [
      asked("where", "Where is the token's lifetime set? See acme/app#97", 70 * MINUTE),
      turn("t1", 70 * MINUTE, 35_000),
      said(
        "a1",
        "It is read once, at start, as [仕様：トークンの更新](https://docs.example.com/auth/refresh) says.",
      ),
      asked("old", "Try it with the old API too", 60 * MINUTE),
      turn("t2", 60 * MINUTE, 40_000, { outcome: "cancelled" }),
      asked("quota", "Compare it with what the provider does", 55 * MINUTE),
      turn("t3", 55 * MINUTE, 4000, {
        outcome: "failed",
        error: { summary: "The service is overloaded", code: -32603, message: "", data: null },
      }),
      asked(
        "refresh",
        "Users are sent back to the login page after an hour, see acme/app#97.\nRefresh the token instead of dropping it, as https://datatracker.ietf.org/doc/html/rfc6749 has it in section 6.\n\n1. Keep `read()` as it is\n2. Ask the server once",
        50 * MINUTE,
        true,
      ),
      turn("t4", 50 * MINUTE, 18 * MINUTE + 5000),
      edited(
        "e1",
        "/w/app/src/auth/token.ts",
        "@@ -10,3 +10,4 @@ export function token()\n const held = read();\n-if (held.expired) return null;\n+if (held.expired) return refresh(held);\n+keep(held);\n return held;\n",
      ),
      edited("e2", "/w/app/src/auth/session.ts", "@@ -1 +1 @@\n-drop();\n+keep();\n"),
      {
        kind: "tool",
        id: "pr",
        title: "gh pr create",
        name: null,
        toolKind: "execute",
        status: "completed",
        content: [],
        locations: [],
        rawInput: { command: 'gh pr create --title "Refresh an expired login token"' },
        rawOutput: "https://github.com/acme/app/pull/128",
        times: { startedAt: now - 34 * MINUTE, endedAt: now - 33 * MINUTE, agent: true },
      },
      said(
        "a2",
        'An expired token is now **refreshed once** before the user is sent to the login page, as [the notes](docs/auth.md#refresh) say.\n\n```svg\n<svg xmlns="http://www.w3.org/2000/svg" width="40" height="10"><rect width="40" height="10" fill="teal"/></svg>\n```',
      ),
      asked("again", "Run the tests again, and fix what fails", 4 * MINUTE),
      turn("t5", 4 * MINUTE, 0, {
        outcome: "running",
        times: { startedAt: now - 4 * MINUTE, endedAt: null, agent: true },
      }),
      said(
        "a3",
        "Running them against http://localhost:5173/ and https://ci.example.com/acme/app.",
      ),
    ],
  };
}

const called = new WeakMap<HTMLElement, string[]>();
const calls = (canvas: HTMLElement) =>
  called.get(canvas.querySelector(".lists-frame") as HTMLElement) ?? [];

function framed(view: HTMLElement, did: string[]): HTMLElement {
  const frame = element("div", { className: "lists-frame details" }, view);
  Object.assign(frame.style, { width: "380px", height: "620px", overflow: "auto" });
  called.set(frame, did);
  return frame;
}

function prompts(state = conversation(Date.now())): HTMLElement {
  const did: string[] = [];
  const view = promptsView("/w/app", "/w/app/web", {
    entry: (id) => did.push(`show ${id}`),
    edit: (one) => did.push(`edit ${one.id}`),
    anew: (one) => did.push(`anew ${one.id}`),
    file: (path) => did.push(`open ${path}`),
    images(arrived) {
      const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
      const files = (held: boolean): Files => ({
        stat: (path) =>
          held && path === "/w/app/web/shots/login.svg" ? { path, len: svg.length } : null,
        read: () => svg,
      });
      setTimeout(() => arrived(files(true)));
      return files(false);
    },
  });
  view.update(askedPrompts(state));
  view.reading("refresh");
  view.show();
  return framed(view.element, did);
}

function links(): HTMLElement {
  const did: string[] = [];
  const view = linksView((id) => did.push(`show ${id}`));
  view.update(conversationLinks(conversation(Date.now())));
  view.show();
  return framed(view.element, did);
}

const titles = (canvas: HTMLElement) =>
  [...canvas.querySelectorAll(".detail-title")].map((one) => one.textContent);
const row = (canvas: HTMLElement, title: string) => {
  const found = [...canvas.querySelectorAll<HTMLElement>(".detail-row")].find((one) =>
    one.querySelector(".detail-title")?.textContent?.startsWith(title),
  );
  if (!found) throw new Error(`no row ${title} among ${titles(canvas).join()}`);
  return found;
};
const says = (canvas: HTMLElement, title: string) =>
  row(canvas, title).querySelector(".detail-says")?.textContent;

/** Each prompt says what came of it, the last first, and marks the one being read. */
export const Prompts: StoryObj = {
  render: () => prompts(),
  play: async ({ canvasElement }) => {
    expect(titles(canvasElement).map((one) => one?.split(" ")[0])).toEqual([
      "Run",
      "Users",
      "Compare",
      "Try",
      "Where",
    ]);
    expect(says(canvasElement, "Run")).toContain("working for 4m");
    expect(says(canvasElement, "Users")).toContain("18m 05s");
    expect(says(canvasElement, "Compare")).toContain("failed after 4s: The service is overloaded");
    expect(says(canvasElement, "Try")).toContain("you stopped it after 40s");
    expect(row(canvasElement, "Users").ariaCurrent).toBe("true");
    expect(row(canvasElement, "Users").textContent).toContain("2 files");
    await pressRowAct(within(row(canvasElement, "Users")).getByTitle("Show in the conversation"));
    await pressRowAct(within(row(canvasElement, "Users")).getByTitle("Edit and send again"));
    expect(calls(canvasElement)).toEqual(["show refresh", "edit refresh"]);
  },
};

/** One opens to its answer and the files it changed, each of them to its diff. */
export const PromptOpened: StoryObj = {
  render: () => prompts(),
  play: async ({ canvasElement }) => {
    await userEvent.click(row(canvasElement, "Users").querySelector(".detail-title") as Element);
    const open = canvasElement.querySelector(".detail-open:not([hidden])") as HTMLElement;
    await waitFor(() => expect(open.querySelectorAll(".markdown-body")).toHaveLength(2));
    const [asked, answered] = open.querySelectorAll(".markdown-body");
    expect([...(asked?.querySelectorAll("ol > li") ?? [])].map((one) => one.textContent)).toEqual([
      "Keep read() as it is",
      "Ask the server once",
    ]);
    expect(asked?.querySelector("code")?.textContent).toBe("read()");
    // A line the user broke stays broken.
    expect(asked?.querySelectorAll("p br")).toHaveLength(1);
    expect(answered?.querySelector("strong")?.textContent).toBe("refreshed once");
    expect(getComputedStyle(answered as Element).fontSize).toBe("12px");
    const link = asked?.querySelector("a") as HTMLAnchorElement;
    canvasElement.addEventListener("click", (event) => event.preventDefault(), { once: true });
    await userEvent.click(link);
    expect(link.target).toBe("_blank");
    await userEvent.click(within(answered as HTMLElement).getByText("the notes"));
    expect(calls(canvasElement)).toEqual(["open /w/app/web/docs/auth.md"]);
    const drawing = answered?.querySelector(".svg-block") as HTMLElement;
    expect([...drawing.children].filter((one) => one.checkVisibility())).toEqual([
      drawing.querySelector("img"),
    ]);
    const file = row(open, "src/auth/token.ts");
    expect(file.textContent).toContain("+2");
    expect(file.textContent).toContain("−1");
    await userEvent.click(file.querySelector(".detail-title") as Element);
    expect([...open.querySelectorAll(".diff .added")].map((one) => one.textContent)).toEqual([
      "+if (held.expired) return refresh(held);\n",
      "+keep(held);\n",
    ]);
  },
};

/** An image the answer names is read from the session's folder once images are allowed. */
export const PromptImage: StoryObj = {
  render: () => {
    const state = conversation(Date.now());
    const shown: Entry = {
      kind: "agent",
      id: "a4",
      content: [text("![The page](shots/login.svg)")],
    };
    return prompts({ ...state, entries: [...state.entries, shown] });
  },
  play: async ({ canvasElement }) => {
    const before = keptMarkdownImages();
    await userEvent.click(row(canvasElement, "Run").querySelector(".detail-title") as Element);
    try {
      keepMarkdownImages({ local: true, web: false });
      await waitFor(() =>
        expect(within(canvasElement).getByAltText("The page").getAttribute("src")).toMatch(
          /^data:/,
        ),
      );
    } finally {
      localStorage.setItem("adroit.markdown-images", JSON.stringify(before));
    }
  },
};

export const PromptsFound: StoryObj = {
  render: () => prompts(),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const named = () => titles(canvasElement).map((one) => one?.split(" ")[0]);
    await userEvent.click(canvas.getByText("Changed files"));
    expect(named()).toEqual(["Users"]);
    await userEvent.click(canvas.getByText("Failed"));
    expect(named()).toEqual(["Compare"]);
    await userEvent.click(canvas.getByText("All"));
    await userEvent.type(canvas.getByPlaceholderText("Find in prompts"), "TOKEN");
    expect(named()).toEqual(["Users", "Where"]);
    await userEvent.type(canvas.getByPlaceholderText("Find in prompts"), " nowhere");
    expect(canvas.getByRole("status").textContent).toBe("No prompt here is like that.");
  },
};

/** Each link says what it is and where it leads, and is opened by pressing its row. */
export const Links: StoryObj = {
  render: links,
  play: async ({ canvasElement }) => {
    expect(titles(canvasElement)).toEqual([
      "Refresh an expired login token",
      "acme/app #97",
      "ci.example.com/acme/app",
      "datatracker.ietf.org/doc/html/rfc6749",
      "仕様：トークンの更新",
      "localhost:5173",
    ]);
    expect(says(canvasElement, "Refresh")).toBe("acme/app #128 · made by the agent");
    expect(says(canvasElement, "acme/app #97")).toBe("from you, 2 times");
    expect(says(canvasElement, "仕様")).toBe("docs.example.com/auth/refresh");
    expect(row(canvasElement, "Refresh").querySelector("a")?.href).toBe(
      "https://github.com/acme/app/pull/128",
    );
    await userEvent.click(within(canvasElement).getByText("From you"));
    expect(titles(canvasElement)).toEqual([
      "acme/app #97",
      "datatracker.ietf.org/doc/html/rfc6749",
    ]);
    await pressRowAct(
      within(row(canvasElement, "datatracker")).getByTitle("Show in the conversation"),
    );
    expect(calls(canvasElement)).toEqual(["show refresh"]);
    await userEvent.click(within(canvasElement).getByText("All"));
  },
};

/** A prompt asked before, taken to a new session's draft with its image. */
export const PromptTakenToADraft: StoryObj = {
  render: () => {
    const frame = shell();
    const canvas = element("canvas", { width: 8, height: 8 });
    const drawn = canvas.toDataURL("image/png").replace("data:image/png;base64,", "");
    const bytes = Uint8Array.from(atob(drawn), (one) => one.charCodeAt(0));
    draftScreen(frame, {
      focus: false,
      machine: "fixture",
      agents: [{ id: "claude", label: "Claude Code" }],
      cwd: "/w",
      prompt: "Why is this misaligned?",
      images: [new File([bytes], "shot.png", { type: "image/png" })],
      kept: async () => [],
      choose: async () => null,
      start: async () => undefined,
    });
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const chat = canvasElement.querySelector("adroit-chat");
    expect(chat?.draft).toBe("Why is this misaligned?");
    await waitFor(() => expect(chat?.attachments).toHaveLength(1));
  },
};
