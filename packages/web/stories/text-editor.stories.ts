import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { EditedFile, type TextFiles } from "../src/edited-file.ts";
import { bindKeys } from "../src/page-keys.ts";
import { fileBar } from "../src/file-bar.ts";
import { openedFrom } from "../src/layout.ts";
import { SAVE_EVENT, textEditor } from "../src/text-editor.ts";
import { fakeFileStreams } from "./machine.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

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

let written: EditedFile | undefined;
let toSession = () => {};
const lost = fn();

/** A document opened from a session, gone from its viewer to the editor and back with what was typed. */
export const ViewerAndEditor: StoryObj = {
  render: () => {
    const frame = framed();
    const files: TextFiles = { read: async () => TEXT, write: async () => ({ op: "saved" }) };
    const file = new EditedFile(files, FOLDER, PLAN, TEXT);
    written = file;
    const viewer = openedFrom({ kind: "file", machine: "mac-studio", path: PLAN }, SHOWN);
    const contents = inWindow(
      frame,
      SHOWN,
      "plan.md",
      (pane, _, resource) => {
        if (resource.kind === "session") return undefined;
        const bar = fileBar(pane, resource, (session) => contents.back(pane.center, session));
        const editor = textEditor(file);
        bar.pane.winbar?.({ name: "plan.md" });
        bar.offer("View", () => contents.become(pane.center, viewer));
        pane.center.replaceChildren(editor.element);
        return { close: () => editor.close(), unsent: () => file.unsaved };
      },
      fakeFileStreams(TEXT),
      {
        lost,
        typed: () => (file.unsaved ? file.text : undefined),
        open: (bar) =>
          contents.become(
            bar.pane.center,
            openedFrom({ kind: "edit", machine: "mac-studio", path: PLAN }, bar.from),
          ),
      },
    );
    contents.open(viewer, "here");
    toSession = () => contents.open(SHOWN, "here");
    lost.mockClear();
    return frame.element;
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(await page.findByRole("button", { name: "Edit" }));
    await waitFor(() => expect(canvasElement.querySelector(".text-editor")).not.toBeNull());
    expect(canvasElement.querySelector(".file-view")).toBeNull();
    expect(page.getByRole("button", { name: "Back to the session" })).toBeVisible();
    written?.type(`${TYPED}${TEXT}`);
    await userEvent.click(page.getByRole("button", { name: "View" }));
    await waitFor(() =>
      expect(canvasElement.querySelector(".file-view .markdown")?.textContent).toContain(
        "Ask about misspelt names.",
      ),
    );
    expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
    expect(page.getByRole("button", { name: "Back to the session" })).toBeVisible();
    toSession();
    expect(lost).toHaveBeenCalledOnce();
    expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
  },
};
