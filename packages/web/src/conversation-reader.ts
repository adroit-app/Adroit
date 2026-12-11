// A conversation read in the desktop app's Neovim: its text, which cannot be
// changed, over the pane it is shown in, until the reader is left or the pane
// is gone.

import type { EditorNotices } from "./editor-notices.ts";
import { type AskEditor, EditorSurface } from "./editor-surface.ts";

export interface Readers {
  ask: AskEditor;
  notices: EditorNotices;
}

const reading = new WeakMap<HTMLElement, EditorSurface>();

/** Reads `text` over `pane`; a reader already open there is given the keys. */
export async function readOver(pane: HTMLElement, text: string, readers: Readers): Promise<void> {
  const open = reading.get(pane);
  if (open) return open.focus();
  const before = document.activeElement;
  let surface: EditorSurface | undefined;
  // A pane closed with its reader open takes the reader with it.
  const gone = new MutationObserver(() => {
    if (!pane.isConnected) leave();
  });
  const leave = () => {
    if (!surface || reading.get(pane) !== surface) return;
    gone.disconnect();
    reading.delete(pane);
    readers.notices.remove(id);
    const left = surface;
    left.element.remove();
    void left.close().catch(() => {});
    if (pane.isConnected && before instanceof HTMLElement) before.focus({ preventScroll: true });
  };
  const id = readers.notices.add({
    draw: (frame) => surface?.draw(frame),
    act: (action) => {
      if (action === "reader.leave") leave();
    },
  });
  surface = new EditorSurface(readers.ask, id, true);
  reading.set(pane, surface);
  pane.append(surface.element);
  gone.observe(document.body, { childList: true, subtree: true });
  try {
    await surface.open(text);
  } catch (error) {
    gone.disconnect();
    reading.delete(pane);
    readers.notices.remove(id);
    surface.element.remove();
    throw error;
  }
  // Left while Neovim started, or the user went elsewhere meanwhile.
  if (reading.get(pane) !== surface) return;
  if (document.activeElement === before || document.activeElement === document.body)
    surface.focus();
}
