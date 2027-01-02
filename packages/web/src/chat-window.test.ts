import type { OpenImage } from "@adroit-app/chat-core";
import type { HostTransport } from "@adroit-app/chat-core/host";
import type { OpenLocation } from "@adroit-app/chat-ui";
import { describe, expect, it } from "vitest";
import {
  offerImagePicker,
  offerWindowRequests,
  shellHost,
  type WindowShown,
} from "./chat-window.ts";

/** The desktop app's shell, answering each request with `answers[command]`, keeping what it was asked. */
function shell(answers: Record<string, unknown> = {}) {
  const asked: [string, Record<string, unknown> | undefined][] = [];
  const transport: HostTransport = {
    async invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
      asked.push([command, args]);
      return answers[command] as T;
    },
  };
  return { asked, transport };
}

/** What `offerWindowRequests` sets on `<adroit-chat>`. */
function chat(): WindowShown {
  return { openLocation: null, openLink: null, pickImages: null, imageActions: null };
}

/** A window's side with nothing of its own, keeping what it was asked to show and open. */
function side() {
  const shown: string[] = [];
  const tabs: string[] = [];
  const shared: File[][] = [];
  return {
    shown,
    tabs,
    shared,
    showFile: (path: string) => shown.push(path),
    openTab: (url: string) => tabs.push(url),
    failed: (_what: string, error: unknown) => {
      throw error;
    },
  };
}

const at = (absolutePath: string): OpenLocation => ({
  path: absolutePath,
  absolutePath,
  source: "tool",
});

const image: OpenImage = {
  data: "iVBORw0KGgo=",
  mimeType: "image/png",
  path: "/work/shot.png",
  source: "message",
};

describe("a draft's image picker", () => {
  it("offers the system dialog before there is a session, including refusals", async () => {
    const app = shell({
      pick_images: {
        images: [{ name: "shot.png", mimeType: "image/png", data: "AA==" }],
        refused: ["The other image could not be read"],
      },
    });
    const draft: Pick<WindowShown, "pickImages"> = { pickImages: null };
    offerImagePicker(draft, app.transport);

    const picked = await draft.pickImages?.();
    expect(picked?.[0]).toBeInstanceOf(File);
    const file = picked?.[0] as File;
    expect(file.name).toBe("shot.png");
    expect(file.type).toBe("image/png");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([0]));
    expect(picked?.[1]).toEqual({ refused: "The other image could not be read" });
    expect(app.asked).toEqual([["pick_images", undefined]]);
  });

  it("leaves choosing images to the file input when there is no native shell", () => {
    const draft = chat();
    offerImagePicker(draft);
    expect(draft.pickImages).toBeNull();
  });
});

describe("the Chat's window requests in the desktop app", () => {
  it("opens a file of a session on the app's own machine in the system's app for it", async () => {
    const app = shell({ image_actions: { share: true } });
    const shown = chat();
    const window = side();

    await offerWindowRequests(shown, { ...window, shell: app.transport, onThisMachine: true });
    const opened = shown.openLocation?.(at("/work/a.ts"));

    expect(opened).toBe(true);
    expect(app.asked).toContainEqual(["open_location", { path: "/work/a.ts" }]);
    expect(window.shown).toEqual([]);
  });

  it("shows a file of a session on another machine in the window's own file view", async () => {
    const app = shell({ image_actions: { share: true } });
    const shown = chat();
    const window = side();

    await offerWindowRequests(shown, { ...window, shell: app.transport, onThisMachine: false });
    const opened = shown.openLocation?.(at("/work/a.ts"));

    expect(opened).toBe(true);
    expect(window.shown).toEqual(["/work/a.ts"]);
    expect(app.asked.map(([command]) => command)).not.toContain("open_location");
  });

  it("opens a link in the system's browser", async () => {
    const app = shell();
    const shown = chat();

    await offerWindowRequests(shown, { ...side(), shell: app.transport, onThisMachine: false });
    shown.openLink?.("https://example.com");

    expect(app.asked).toContainEqual(["open_link", { url: "https://example.com" }]);
  });

  it("chooses images in the system's file dialog", async () => {
    const app = shell({
      pick_images: {
        images: [{ name: "a.png", mimeType: "image/png", data: "AA==" }],
        refused: [],
      },
    });
    const shown = chat();

    await offerWindowRequests(shown, { ...side(), shell: app.transport, onThisMachine: false });
    const picked = await shown.pickImages?.();

    expect(picked).toHaveLength(1);
    expect(app.asked).toContainEqual(["pick_images", undefined]);
  });

  it("opens, reveals, shares and copies an image of a session on its own machine", async () => {
    const app = shell({ image_actions: { share: true } });
    const shown = chat();

    await offerWindowRequests(shown, { ...side(), shell: app.transport, onThisMachine: true });
    await shown.imageActions?.openWithApp?.(image);
    await shown.imageActions?.reveal?.(image);
    await shown.imageActions?.copyText?.("/work/shot.png");

    expect(shown.imageActions?.share).toBeDefined();
    expect(app.asked).toContainEqual(["image_open", { image }]);
    expect(app.asked).toContainEqual(["image_reveal", { image }]);
    expect(app.asked).toContainEqual(["copy_text", { text: "/work/shot.png" }]);
  });

  it("opens an image of another machine from its bytes, never a file of the same path here", async () => {
    const app = shell({ image_actions: { share: true } });
    const shown = chat();

    await offerWindowRequests(shown, { ...side(), shell: app.transport, onThisMachine: false });
    await shown.imageActions?.openWithApp?.(image);

    const { path: _elsewhere, ...bytes } = image;
    expect(app.asked).toContainEqual(["image_open", { image: bytes }]);
    expect(shown.imageActions?.reveal).toBeUndefined();
  });
});

describe("the Chat's window requests in a browser", () => {
  it("shows a file in the window's own file view and opens a link in a new tab", async () => {
    const shown = chat();
    const window = side();

    await offerWindowRequests(shown, { ...window, onThisMachine: true });
    shown.openLocation?.(at("/work/a.ts"));
    shown.openLink?.("https://example.com");

    expect(window.shown).toEqual(["/work/a.ts"]);
    expect(window.tabs).toEqual(["https://example.com"]);
  });

  it("leaves choosing images to the Chat's own file input", async () => {
    const shown = chat();

    await offerWindowRequests(shown, { ...side(), onThisMachine: true });

    expect(shown.pickImages).toBeNull();
  });

  it("leaves the clipboard to the page and shares only where the page can", async () => {
    const plain = chat();
    await offerWindowRequests(plain, { ...side(), onThisMachine: true });
    expect(plain.imageActions).toBeNull();

    const sharing = chat();
    const window = side();
    await offerWindowRequests(sharing, {
      ...window,
      onThisMachine: true,
      share: async (files) => {
        window.shared.push(files);
      },
    });
    const anchor: DOMRect = {
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      top: 0,
      left: 0,
      right: 1,
      bottom: 1,
      toJSON: () => ({}),
    };
    await sharing.imageActions?.share?.(image, anchor);

    expect(sharing.imageActions?.copyText).toBeUndefined();
    expect(window.shared[0]?.[0]?.name).toBe("shot.png");
    expect(window.shared[0]?.[0]?.type).toBe("image/png");
  });

  it("says a relative path it could not resolve is not opened here", async () => {
    const shown = chat();
    const window = side();

    await offerWindowRequests(shown, { ...window, onThisMachine: true });
    const opened = shown.openLocation?.({ path: "a.ts", source: "code" });

    expect(opened).toBeUndefined();
    expect(window.shown).toEqual([]);
  });
});

it("offers what the session's machine serves to the window before the browser", async () => {
  const shown = chat();
  const app = shell();
  const local: string[] = [];
  const openLocal = (url: string) => url.includes("localhost") && local.push(url) > 0;
  await offerWindowRequests(shown, {
    ...side(),
    shell: app.transport,
    openLocal,
    onThisMachine: false,
  });
  app.asked.length = 0;

  expect(shown.openLink?.("http://localhost:5173/")).toBe(true);
  expect(app.asked).toEqual([]);
  shown.openLink?.("https://example.com/");
  expect(local).toEqual(["http://localhost:5173/"]);
  expect(app.asked).toHaveLength(1);
});

describe("the desktop app's shell as the Chat's host", () => {
  it("asks the shell's chat_host command, the request named with its arguments", async () => {
    const asked: [string, unknown][] = [];
    const invoke = async <T>(command: string, args?: unknown): Promise<T> => {
      asked.push([command, args]);
      return null as T;
    };

    await shellHost(invoke).invoke("copy_text", { text: "hi" });
    await shellHost(invoke).invoke("pick_images");

    expect(asked).toEqual([
      ["chat_host", { command: "copy_text", args: { text: "hi" } }],
      ["chat_host", { command: "pick_images", args: null }],
    ]);
  });
});
