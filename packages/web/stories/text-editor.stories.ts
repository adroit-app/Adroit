import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, waitFor } from "storybook/test";
import { EditedFile, type TextFiles } from "../src/edited-file.ts";
import { bindKeys } from "../src/page-keys.ts";
import { SAVE_EVENT, textEditor } from "../src/text-editor.ts";
import { framed, inWindow } from "./window.ts";

const meta: Meta = { title: "Text editor" };
export default meta;

const FOLDER = "/Users/me/src/bookshop";
const PLAN = `${FOLDER}/docs/plan.md`;
const CART = `${FOLDER}/src/cart.ts`;
const SOURCE = `import type { Book } from "./book.ts";

/** What a reader is about to buy. */
export class Cart {
  readonly #books = new Map<string, number>();

  add(book: Book, count = 1): void {
    this.#books.set(book.isbn, (this.#books.get(book.isbn) ?? 0) + count);
  }

  get size(): number {
    return [...this.#books.values()].reduce((sum, count) => sum + count, 0);
  }
}
`;
const TEXT = `# Search the catalogue

- [x] Index titles and authors
- [ ] Rank exact matches first
- [ ] Say so when nothing is found

The search box sits above the list, and narrows it as you type.
`;

let bound: AbortController | undefined;

/** The editor on a disk of its own, which something else writes to when `raced`. */
function page(path?: string, { typed = "", raced = false } = {}) {
  const disk = new Map([
    [PLAN, TEXT],
    [CART, SOURCE],
  ]);
  const files: TextFiles = {
    read: async (from) => disk.get(from) ?? "",
    write: async (to, text, over) => {
      if (over !== undefined && (disk.get(to) ?? null) !== over) return { op: "changed" };
      disk.set(to, text);
      return { op: "saved" };
    },
  };
  const frame = framed();
  const file = new EditedFile(files, FOLDER, path, path && disk.get(path));
  if (typed !== "") file.type(`${typed}${file.text}`);
  if (raced) disk.set(PLAN, `${TEXT}\nWritten by an agent.\n`);
  const label = path?.slice(path.lastIndexOf("/") + 1) ?? "New file";
  inWindow(
    frame,
    { kind: "edit", machine: "mac-studio", path: path ?? `${FOLDER}/${label}` },
    label,
    (pane) => {
      const editor = textEditor(file);
      pane.center.replaceChildren(editor.element);
      pane.describes(false);
      return {
        close: () => editor.close(),
        focus: () => editor.focus(),
        unsent: () => file.unsaved,
      };
    },
  );
  bound?.abort();
  bound = new AbortController();
  bindKeys(frame, { waiting() {}, signal: bound.signal });
  return frame.element;
}

/** A file of the workspace. */
export const OpenFile: StoryObj = { render: () => page(PLAN) };

/** A source file, coloured by its name. */
export const SourceFile: StoryObj = { render: () => page(CART) };

/** A new file, named as it is first saved. */
export const NewFile: StoryObj = { render: () => page() };

const TYPED = "Ask about misspelt names.\n\n";

/** Typed in and not saved. */
export const Unsaved: StoryObj = { render: () => page(PLAN, { typed: TYPED }) };

/** Saved while an agent wrote to the same file. */
export const ChangedOnDisk: StoryObj = {
  render: () => page(PLAN, { typed: TYPED, raced: true }),
  play: async ({ canvasElement }) => {
    const editor = await waitFor(() => {
      const found = canvasElement.querySelector(".text-editor");
      if (!found) throw new Error("no editor yet");
      return found;
    });
    editor.dispatchEvent(new Event(SAVE_EVENT));
    await waitFor(() =>
      expect(editor.querySelector<HTMLElement>(".text-editor-clash")?.hidden).toBe(false),
    );
  },
};
