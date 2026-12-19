// A text file being written in Adroit's own editor: what was typed against
// what is on the disk, and saving one over the other.

/** What became of a save. */
export type Saved =
  | { op: "saved" }
  /** Written by something else since it was read, so nothing was written over it. */
  | { op: "changed" }
  | { op: "refused"; reason: string };

/** The machine's side of a file being written. */
export interface TextFiles {
  read(path: string): Promise<string>;
  /** Writes `text`, unless the file no longer holds `over`; none writes over anything, and `null` only a new file. */
  write(path: string, text: string, over: string | null | undefined): Promise<Saved>;
}

export type Standing =
  | { at: "saved" | "modified" | "saving" | "changed" }
  | { at: "failed"; reason: string };

export class EditedFile {
  readonly folder: string;
  #files: TextFiles;
  #path: string | undefined;
  #disk: string | null;
  #text: string;
  #standing: Standing = { at: "saved" };
  #watchers = new Set<() => void>();

  /** The file `path` holding `text`, or a new one to be named within `folder`. */
  constructor(files: TextFiles, folder: string, path?: string, text = "") {
    this.#files = files;
    this.folder = folder;
    this.#path = path;
    this.#disk = path === undefined ? null : text;
    this.#text = text;
  }

  get path(): string | undefined {
    return this.#path;
  }

  get text(): string {
    return this.#text;
  }

  get standing(): Standing {
    return this.#standing;
  }

  /** Whether closing it would lose what was typed. */
  get unsaved(): boolean {
    return this.#text !== (this.#disk ?? "");
  }

  /** Tells `seen` of each change to it, until the returned function is called. */
  watch(seen: () => void): () => void {
    this.#watchers.add(seen);
    return () => void this.#watchers.delete(seen);
  }

  #stands(standing: Standing): void {
    this.#standing = standing;
    for (const seen of [...this.#watchers]) seen();
  }

  type(text: string): void {
    this.#text = text;
    const kept = this.#standing.at === "saving" || this.#standing.at === "changed";
    this.#stands(kept ? this.#standing : { at: this.unsaved ? "modified" : "saved" });
  }

  /** Saves it, as `name` within its folder when it has none yet; `overwrite` whatever is there. */
  async save(name?: string, overwrite = false): Promise<void> {
    if (this.#standing.at === "saving") return;
    const path = this.#path ?? (name?.trim() ? `${this.folder}/${name.trim()}` : undefined);
    if (path === undefined) {
      this.#stands({ at: "failed", reason: "Name the file first" });
      return;
    }
    const text = this.#text;
    this.#stands({ at: "saving" });
    let saved: Saved;
    try {
      saved = await this.#files.write(path, text, overwrite ? undefined : this.#disk);
    } catch (error) {
      saved = { op: "refused", reason: error instanceof Error ? error.message : String(error) };
    }
    if (saved.op === "refused") this.#stands({ at: "failed", reason: saved.reason });
    else if (saved.op === "changed")
      this.#stands(
        this.#path === undefined
          ? { at: "failed", reason: "A file of that name is there already" }
          : { at: "changed" },
      );
    else {
      this.#path = path;
      this.#disk = text;
      this.#stands({ at: this.unsaved ? "modified" : "saved" });
    }
  }

  /** Takes what is on the disk in place of what was typed. */
  async reload(): Promise<void> {
    if (this.#path === undefined) return;
    const given = this.#text;
    try {
      const text = await this.#files.read(this.#path);
      // Typed in meanwhile, it is asked of again rather than lost.
      if (this.#text !== given) return;
      this.#disk = text;
      this.#text = text;
      this.#stands({ at: "saved" });
    } catch (error) {
      this.#stands({
        at: "failed",
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
