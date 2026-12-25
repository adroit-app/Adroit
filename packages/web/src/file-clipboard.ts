// What was copied or cut in the window's file trees, and the system's
// clipboard beside it: what is copied here can be pasted in other programs,
// and in the app the files another program copied can be pasted here.

import { type Clip, leftToMove } from "./file-operations.ts";
import type { FileReply } from "./folders.ts";

/** What the system's clipboard holds. */
export interface SystemHeld {
  /** None when it holds something else. */
  files: string[];
  /** Tells one time something was put there from another; null where the system does not say. */
  change: number | null;
}

/** The system's clipboard as the app reaches it, holding files of its own machine. */
export interface SystemFiles {
  /** The machine the app runs on. */
  machine(): string;
  /** Puts files there, and gives what it holds then. */
  write(paths: readonly string[]): Promise<SystemHeld>;
  read(): Promise<SystemHeld>;
}

export class FileClipboard {
  readonly #writeText: (text: string) => Promise<void>;
  readonly #system: SystemFiles | undefined;
  #clip: Clip | undefined;
  /** What the system's held once `#clip` was taken: anything else was copied since. */
  #seen: SystemHeld = nothing;

  constructor(writeText: (text: string) => Promise<void>, system?: SystemFiles) {
    this.#writeText = writeText;
    this.#system = system;
  }

  /** Whether there may be something to paste; the system's is not read to tell. */
  get mayHold(): boolean {
    return this.#clip !== undefined || this.#system !== undefined;
  }

  /**
   * Keeps `clip` to be pasted, and puts it on the system's clipboard: as files
   * when they are on the app's machine, else as their paths. Rejects when the
   * system took nothing; `clip` can be pasted here all the same.
   */
  async hold(clip: Clip): Promise<void> {
    this.#clip = clip;
    const system = this.#system;
    if (system !== undefined && system.machine() === clip.machine) {
      try {
        this.#seen = await system.write(clip.paths);
      } catch (error) {
        this.#seen = await this.#read();
        throw error;
      }
      return;
    }
    try {
      // Called with nothing awaited before: a browser lets a page write only
      // while it answers the user.
      await this.#writeText(clip.paths.join("\n"));
    } finally {
      this.#seen = await this.#read();
    }
  }

  /** What a paste puts: what was copied last, here or in another program. */
  async held(): Promise<Clip | undefined> {
    const now = await this.#read();
    if (this.#system === undefined || now.files.length === 0 || same(now, this.#seen))
      return this.#clip;
    return { machine: this.#system.machine(), paths: now.files, moving: false };
  }

  /** Keeps of a `clip` that was cut what `reply` says did not move. */
  moved(clip: Clip, reply: FileReply): void {
    if (this.#clip === clip) this.#clip = leftToMove(clip, reply);
  }

  async #read(): Promise<SystemHeld> {
    try {
      return (await this.#system?.read()) ?? nothing;
    } catch (error) {
      console.debug("The system's clipboard could not be read", error);
      return nothing;
    }
  }
}

const nothing: SystemHeld = { files: [], change: null };

const same = (a: SystemHeld, b: SystemHeld) =>
  a.change !== null || b.change !== null
    ? a.change === b.change
    : a.files.length === b.files.length && a.files.every((path, at) => path === b.files[at]);
