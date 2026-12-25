import type { ConversationReplay } from "@adroit/chat";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect } from "storybook/test";
import { cachedConversation } from "../src/cached-conversation.ts";
import { ConversationCache } from "../src/conversation-cache.ts";
import { conversationOpening } from "../src/conversation-opening.ts";
import { element } from "../src/dom.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

const meta: Meta = { title: "Conversation Cache" };
export default meta;
const saved = (text: string): ConversationReplay => ({
  sessionId: "native",
  through: 8,
  stopped: false,
  updates: [
    {
      sessionId: "native",
      update: {
        sessionUpdate: "agent_message_chunk",
        messageId: "saved",
        content: { type: "text", text },
      },
    },
  ],
});

/** The session's place in a window, for `draw` to fill while its conversation opens. */
function opening(draw: (center: HTMLElement) => void): HTMLElement {
  const frame = framed({ shown: "s-wait" });
  inWindow(frame, SHOWN, "Fix the expired login token", (pane) => {
    draw(pane.center);
    return { close() {} };
  });
  return frame.element;
}

export const Storage: StoryObj = {
  render: () => element("p", { className: "cache-test-result" }, "Checking saved history…"),
  play: async ({ canvasElement }) => {
    const limits = {
      database: "adroit.cache-fixture",
      sessions: 2,
      totalBytes: 4096,
      sessionBytes: 512,
      deletions: 4,
    };
    await new Promise<void>((resolve, reject) => {
      const removing = indexedDB.deleteDatabase(limits.database);
      removing.onsuccess = () => resolve();
      removing.onerror = () => reject(removing.error);
    });
    const cache = new ConversationCache(indexedDB, limits);
    await cache.removeMachine("a");
    await cache.removeMachine("b");
    // Removed entries are fenced against late writes for that instance.
    const first = new ConversationCache(indexedDB, limits);
    await first.allowMachine("a");
    await first.allowMachine("b");
    expect(await first.put("a", "one", saved("First saved conversation"))).toBe(true);
    expect(await first.get("b", "one")).toBeUndefined();
    const reopened = new ConversationCache(indexedDB, limits);
    expect((await reopened.get("a", "one"))?.updates).toEqual(
      saved("First saved conversation").updates,
    );
    expect(await first.put("a", "two", saved("Second"))).toBe(true);
    expect(await first.put("b", "three", saved("Third"))).toBe(true);
    expect(await first.get("a", "one")).toBeUndefined();
    expect((await first.get("a", "two"))?.sessionId).toBe("native");
    expect(await first.put("a", "large", saved("x".repeat(600)))).toBe(false);
    expect(await first.get("a", "large")).toBeUndefined();
    await first.remove("a", "two");
    expect(await reopened.get("a", "two")).toBeUndefined();
    expect(await reopened.put("a", "two", saved("Late write from another window"))).toBe(false);
    await first.removeMachine("b");
    expect(await reopened.get("b", "three")).toBeUndefined();
    expect(await reopened.put("b", "three", saved("Late write from a removed machine"))).toBe(
      false,
    );
    await reopened.allowMachine("b");
    expect(await reopened.put("b", "three", saved("Read again after adding the machine"))).toBe(
      true,
    );
    // Fence overflow retires already-open writers without growing the database.
    for (let i = 0; i < 12; i++) await first.remove("a", `deleted-${i}`);
    expect(await reopened.put("a", "old-writer", saved("Must stay forgotten"))).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const fresh = new ConversationCache(indexedDB, limits);
    expect(await fresh.put("a", "new-writer", saved("Newly read history"))).toBe(true);
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(limits.database, 2);
      request.onsuccess = () => resolve(request.result);
    });
    const fences = await new Promise<number>((resolve) => {
      const request = db.transaction("gone").objectStore("gone").count();
      request.onsuccess = () => resolve(request.result);
    });
    expect(fences).toBeLessThanOrEqual(limits.deletions);
    db.close();
    canvasElement.querySelector(".cache-test-result")?.setAttribute("data-passed", "true");
    const result = canvasElement.querySelector(".cache-test-result");
    if (result) result.textContent = "Saved history storage checks passed";
  },
};

export const SavedPreview: StoryObj = {
  render: () =>
    opening((center) => {
      conversationOpening(center);
      cachedConversation(
        saved("The saved conversation is visible before the network replies."),
        () => {},
      ).mount(center);
    }),
};

let stopDelayed = () => {};
function delayedReconnect(lateCache = false) {
  stopDelayed();
  const lifetime = new AbortController();
  let active = true;
  let close = () => {};
  stopDelayed = () => {
    active = false;
    lifetime.abort();
    close();
  };
  const connect = async (center: HTMLElement) => {
    conversationOpening(center);
    const { sessionChat } = await import("@adroit/chat");
    const { openCachedConversation } = await import("../src/cached-opening.ts");
    const cache = new ConversationCache(indexedDB, {
      database: "adroit.delayed-cache-fixture",
    });
    await cache.put("fixture", "session", saved("Saved history before the network replies."));
    if (!active) return;
    const incoming: Uint8Array[] = [];
    let receive: ((message: Uint8Array | undefined) => void) | undefined;
    const reply = (...messages: unknown[]) => {
      const bytes = new TextEncoder().encode(
        `${messages.map((message) => JSON.stringify(message)).join("\n")}\n`,
      );
      if (receive) {
        const take = receive;
        receive = undefined;
        take(bytes);
      } else incoming.push(bytes);
    };
    let partial = "";
    const channel = {
      async send(bytes: Uint8Array) {
        partial += new TextDecoder().decode(bytes);
        for (;;) {
          const at = partial.indexOf("\n");
          if (at < 0) break;
          const message = JSON.parse(partial.slice(0, at));
          partial = partial.slice(at + 1);
          if (message.op === "acp" && message.acp.method === "initialize")
            reply({
              op: "acp",
              acp: { jsonrpc: "2.0", id: message.acp.id, result: { capabilities: {} } },
            });
        }
      },
      recv: () =>
        incoming.length
          ? Promise.resolve(incoming.shift())
          : new Promise<Uint8Array | undefined>((resolve) => {
              receive = resolve;
            }),
      close() {
        receive?.(undefined);
        receive = undefined;
      },
    };
    window.addEventListener(
      "fixture-reconnect",
      () =>
        reply(
          { op: "hello", session: "replacement-native", acp: { protocol: 2, sdk: "fixture" } },
          {
            op: "entry",
            seq: 1,
            at: 0,
            acp: {
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "replacement-native",
                update: {
                  sessionUpdate: "agent_message_chunk",
                  messageId: "fresh",
                  content: { type: "text", text: "Fresh authoritative conversation." },
                },
              },
            },
          },
          { op: "caught_up", last: 1 },
        ),
      { once: true, signal: lifetime.signal },
    );
    window.addEventListener("fixture-reconnect-fail", () => channel.close(), {
      once: true,
      signal: lifetime.signal,
    });
    const opening = await openCachedConversation({
      parent: center,
      signal: lifetime.signal,
      cache: lateCache
        ? {
            get: async (machine, session) => {
              await new Promise((resolve) => setTimeout(resolve, 500));
              return cache.get(machine, session);
            },
          }
        : cache,
      machine: "fixture",
      session: "session",
      current: () => active,
      retry() {},
      open: () => sessionChat(channel),
    });
    if (!opening) return;
    if ("offline" in opening) {
      close = () => opening.offline.close();
      return;
    }
    const chat = document.createElement("adroit-chat");
    chat.connection = opening.connection;
    center.replaceChildren(chat);
    opening.preview?.mount(center);
    close = () => {
      opening.preview?.close();
      opening.connection.close();
      chat.remove();
    };
    await chat.updateComplete;
    await opening.connection.replayed();
    await chat.updateComplete;
    opening.preview?.close();
    center.dataset.cacheLive = "true";
  };
  return opening((center) => {
    void connect(center).catch((error) => {
      center.textContent = String(error);
    });
  });
}
export const DelayedReconnect: StoryObj = {
  beforeEach: () => () => stopDelayed(),
  render: () => delayedReconnect(),
};
export const LateSavedPreview: StoryObj = {
  beforeEach: () => () => stopDelayed(),
  render: () => delayedReconnect(true),
};

export const Opening: StoryObj = {
  render: () =>
    opening((center) => {
      const waiting = conversationOpening(center);
      window.addEventListener("fixture-connected", waiting.close, { once: true });
    }),
};

export const FastOpening: StoryObj = {
  render: () =>
    opening((center) => {
      const waiting = conversationOpening(center);
      waiting.close();
      center.dataset.connected = "true";
    }),
};
