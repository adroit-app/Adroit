// What the desktop shell tells of its editors, each told to the editor it is
// about.

import type { EditorFrame } from "./editor-frame.ts";

/** What an editor tells: a frame to draw, an action it asks for, or a word being written. */
export interface EditorNotice {
  editor: string;
  draw?: EditorFrame;
  act?: string;
  complete?: { word: string; column: number };
}

/** What an editor's notices are told to. */
export interface EditorListener {
  draw(frame: EditorFrame): void;
  act(action: string): void;
  complete?(word: string, column: number): void;
}

export class EditorNotices {
  readonly #open = new Map<string, EditorListener>();
  #made = 0;
  // Every window hears of every editor the shell runs.
  readonly #window = crypto.randomUUID();

  /** Names an editor whose notices go to `listener`. */
  add(listener: EditorListener): string {
    this.#made += 1;
    const id = `${this.#window}:${this.#made}`;
    this.#open.set(id, listener);
    return id;
  }

  remove(id: string): void {
    this.#open.delete(id);
  }

  told(notice: EditorNotice): void {
    const open = this.#open.get(notice.editor);
    if (!open) return;
    if (notice.draw) open.draw(notice.draw);
    if (notice.act !== undefined) open.act(notice.act);
    if (notice.complete) open.complete?.(notice.complete.word, notice.complete.column);
  }
}
