// The desktop app's editor, written in in the place of a conversation's
// composer: it holds the chat's draft, keeps the draft as it is written,
// and sends what it holds when it asks to.

import type { CompletionItem, CompletionProvider, SendOptions } from "@adroit-app/chat-core";
import { EditorCompletion } from "./editor-completion.ts";
import type { EditorNotices } from "./editor-notices.ts";
import { type AskEditor, EditorSurface } from "./editor-surface.ts";
import { status } from "./status-line.ts";

/** What the editor needs of the chat it writes in. */
export interface EditedChat extends HTMLElement {
  draft: string;
  send(text: string, options?: SendOptions): void;
  /** What the chat's completion providers of `trigger` complete `query` with. */
  complete(trigger: string, query: string, signal?: AbortSignal): Promise<CompletionItem[]>;
  completionProviders: CompletionProvider[];
}

export interface PromptEditors {
  ask: AskEditor;
  notices: EditorNotices;
  /** Runs one of the page's own actions, named as a key binding names it. */
  run(action: string): void;
}

/** How long drawing settles before the draft is read from the editor. */
const SETTLED_MS = 300;

/**
 * Puts the editor in `chat`'s composer slot, holding its draft; what takes
 * it away again, once its last text is the chat's draft, or `undefined` when
 * no editor opened and the chat keeps its own composer.
 */
export async function slotEditor(
  chat: EditedChat,
  editors: PromptEditors,
): Promise<(() => Promise<void>) | undefined> {
  let surface: EditorSurface | undefined;
  let settling: ReturnType<typeof setTimeout> | undefined;
  // The chat keeps the draft, as the page keeps every composer's; a draft
  // the page puts there itself, given back or shared from another pane, is
  // put in the editor.
  let writing = false;
  // What the editor was last known to hold, by the page.
  let known = chat.draft;
  const write = (text: string) => {
    writing = true;
    try {
      chat.draft = text;
    } finally {
      writing = false;
    }
  };
  // Typing not yet kept is the latest writing, and a draft shared meanwhile
  // does not replace it; it is shared in its turn once kept.
  const putBack = () => {
    if (writing || settling !== undefined || chat.draft === known) return;
    known = chat.draft;
    void surface?.requests.send({ op: "set", text: known });
  };
  const keepDraft = (on: EditorSurface) => {
    clearTimeout(settling);
    settling = setTimeout(() => {
      on.requests.text().then(
        (text) => {
          settling = undefined;
          // Drawn with nothing typed: a draft shared meanwhile is put in.
          if (text === known) return putBack();
          known = text;
          write(text);
        },
        () => {
          settling = undefined;
        },
      );
    }, SETTLED_MS);
  };
  const act = async (action: string, on: EditorSurface) => {
    if (action !== "prompt.send") return editors.run(action);
    const text = await on.requests.take();
    if (!text) return;
    known = "";
    const resources = completion.resources(text);
    chat.send(text, resources.length > 0 ? { resources } : undefined);
    write("");
  };
  // The agent's `/` commands, and whatever the page's providers complete.
  const completion = new EditorCompletion(
    (trigger, query, signal) => chat.complete(trigger, query, signal),
    () => [
      "/",
      // A kind prefix such as `#s:` is told apart by the chat itself.
      ...chat.completionProviders.flatMap(({ trigger }) =>
        typeof trigger === "string" ? [trigger] : [],
      ),
    ],
  );
  const id = editors.notices.add({
    draw(frame) {
      if (!surface) return;
      surface.draw(frame);
      keepDraft(surface);
    },
    act(action) {
      if (surface) void act(action, surface).catch(() => {});
    },
    complete(word, column) {
      void completion.offer(word, column).then((offer) => {
        if (offer) void surface?.requests.send({ ...offer });
      });
    },
  });
  surface = new EditorSurface(editors.ask, id);
  // Typing is unsaved from when it is sent, before Neovim draws it.
  surface.ontyped = () => surface && keepDraft(surface);
  chat.append(surface.element);
  try {
    await surface.open(known);
  } catch (error) {
    status.failed("No editor opened; the composer stays", error);
    editors.notices.remove(id);
    surface.element.remove();
    return undefined;
  }
  chat.addEventListener("draft-change", putBack);
  // A draft put in the chat while the editor was starting.
  putBack();
  const opened = surface;
  return async () => {
    clearTimeout(settling);
    chat.removeEventListener("draft-change", putBack);
    editors.notices.remove(id);
    opened.element.remove();
    try {
      write(await opened.close());
    } catch (error) {
      console.warn("The editor's last text could not be read", error);
    }
  };
}
