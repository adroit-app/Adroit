// What the desktop shell tells of its editors, each told to the editor it is
// about.

import type { EditorFrame } from "./editor-frame.ts";

/** What an editor tells: a frame to draw, or an action it asks for. */
export interface EditorNotice {
  editor: string;
  draw?: EditorFrame;
  act?: string;
}

interface Drawn {
  draw(frame: EditorFrame): void;
}

export class EditorNotices {
  readonly #open = new Map<string, { surface: Drawn; act: (action: string) => void }>();
  #made = 0;
  // Every window hears of every editor the shell runs.
  readonly #window = crypto.randomUUID();

  /** Names an editor for `surface`, which draws it, and `act`, which does what it asks. */
  add(surface: Drawn, act: (action: string) => void): string {
    this.#made += 1;
    const id = `${this.#window}:${this.#made}`;
    this.#open.set(id, { surface, act });
    return id;
  }

  remove(id: string): void {
    this.#open.delete(id);
  }

  told(notice: EditorNotice): void {
    const open = this.#open.get(notice.editor);
    if (!open) return;
    if (notice.draw) open.surface.draw(notice.draw);
    if (notice.act !== undefined) open.act(notice.act);
  }
}
