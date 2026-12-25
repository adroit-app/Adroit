import type { Meta, StoryContext, StoryObj } from "@storybook/web-components-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type { CreateEntry } from "../src/file-creation.ts";
import { FileClipboard } from "../src/file-clipboard.ts";
import type { EntryOperations } from "../src/file-operations.ts";
import { sessionScreen } from "../src/session-screen.ts";
import {
  type Folder,
  MAX_FOLDERS,
  type Repository,
  type Sight,
  type Work,
  type WorkWatch,
} from "../src/work.ts";
import { fakeConversation, fakeWork, ROOT, SESSIONS } from "./machine.ts";
import { framed, inWindow, SHOWN } from "./window.ts";

const meta: Meta = { title: "Files/Create" };
export default meta;
const listed = (entries: { name: string; directory: boolean }[]): Folder => ({
  state: "listed",
  entries,
  truncated: false,
});
class SnapshotWork implements WorkWatch {
  readonly ended = new Promise<string | null>(() => {});
  readonly looks: string[][] = [];
  readonly subscribers = new Set<(work: Work) => void>();
  folders = new Map<string, Folder>();
  repository: Repository | undefined;
  sights: Partial<Sight>[] = [];
  auto = true;
  look(part: Partial<Sight>) {
    this.sights.push(part);
    if (part.folders) this.looks.push([...part.folders]);
    if (this.auto) queueMicrotask(() => this.emit(this.folders));
  }
  watch(seen: (work: Work) => void) {
    this.subscribers.add(seen);
    return () => this.subscribers.delete(seen);
  }
  close() {
    this.subscribers.clear();
  }
  emit(folders: ReadonlyMap<string, Folder>) {
    for (const seen of this.subscribers)
      seen({ folders: new Map(folders), repository: this.repository });
  }
}
type Mode = "normal" | "stale" | "capacity" | "refused";
type Copied = { system: string[]; texts: string[] };
type Fixture = {
  copied: Copied;
  element: HTMLElement;
  work: SnapshotWork;
  calls: { folder: string; name: string; directory: boolean; path: string }[];
  operations: unknown[][];
};
const fixtures = new WeakMap<HTMLElement, Fixture>();
function fixture(mode: Mode): HTMLElement {
  const [session] = SESSIONS;
  if (session === undefined) throw new Error("no session to show");
  const frame = framed({ shown: session.id });
  frame.element.classList.add("file-create-fixture");
  const work = new SnapshotWork();
  const calls: Fixture["calls"] = [];
  const operations: Fixture["operations"] = [];
  const copied: Copied = { system: [], texts: [] };
  const operate: EntryOperations = {
    machine: "here",
    called: (machine) => machine,
    clipboard: new FileClipboard(async (text) => void copied.texts.push(text), {
      machine: () => "here",
      write: async (paths) => {
        copied.system = [...paths];
        return { files: copied.system, change: null };
      },
      read: async () => ({ files: copied.system, change: null }),
    }),
    transfer: async ({ machine, paths, moving }, folder) => {
      operations.push([
        ...(machine === "here" ? [] : [machine]),
        "transfer",
        paths,
        folder,
        moving,
      ]);
      const name = (path: string) => path.slice(path.lastIndexOf("/") + 1);
      return {
        op: "transferred",
        paths: paths.map((path) => `${folder}/${name(path)}`),
        skipped: [],
      };
    },
    trash: async (paths) => {
      operations.push(["trash", paths]);
      return { op: "trashed", paths };
    },
  };
  if (mode === "capacity") {
    const entries = Array.from({ length: MAX_FOLDERS - 1 }, (_, index) => ({
      name: `folder-${String(index).padStart(2, "0")}`,
      directory: true,
    }));
    work.folders.set(ROOT, listed(entries));
    for (const entry of entries) work.folders.set(`${ROOT}/${entry.name}`, listed([]));
  } else {
    work.folders.set(
      ROOT,
      listed([
        { name: "clicked", directory: true },
        { name: "seed.txt", directory: false },
      ]),
    );
    work.folders.set(`${ROOT}/clicked`, listed([{ name: "existing.txt", directory: false }]));
  }
  const create: CreateEntry = async (folder, name, directory) => {
    const path = `${folder}/${name}`;
    calls.push({ folder, name, directory, path });
    return mode === "refused"
      ? { op: "refused", reason: "The destination already exists; the original bytes were kept." }
      : { op: "created", path, directory };
  };
  const chat = document.createElement("adroit-chat");
  chat.connection = fakeConversation();
  inWindow(frame, SHOWN, session.title ?? "Session", (pane) => {
    // Each view of the details opens a stream of its own as it is first shown.
    let ofFiles = false;
    const screen = sessionScreen(pane, "mac-studio", {
      session,
      chat,
      work: () => (ofFiles ? work : fakeWork()),
      find: async () => ({ op: "found", root: ROOT, files: [], truncated: false }),
      createEntry: create,
      operateEntries: operate,
      reveal: {
        label: (directory) => (directory ? "Open in Finder" : "Show in Finder"),
        show: (path) => operations.push(["reveal", path]),
      },
      openFile: () => {
        throw new Error("not opened");
      },
      showFile() {},
      run: async () => ({ op: "done" }),
      show() {},
    });
    ofFiles = true;
    tabOf(pane.details, "Files").click();
    ofFiles = false;
    return {
      session: screen,
      close: () => screen.close(),
      active: (on, described = on) => screen.active?.(described),
    };
  });
  fixtures.set(frame.element, { element: frame.element, work, calls, operations, copied });
  return frame.element;
}
function tabOf(element: HTMLElement, title: string): HTMLButtonElement {
  const found = element.querySelector<HTMLButtonElement>(`.panel-tab[title="${title}"]`);
  if (!found) throw new Error(`no tab ${title}`);
  return found;
}
function mounted(canvas: HTMLElement): Fixture {
  return fixtures.get(canvas.querySelector(".file-create-fixture") as HTMLElement) as Fixture;
}
function complete(fixture: Fixture) {
  fixture.element.dataset.fileCreateChecked = "true";
}
function row(fixture: Fixture, path: string) {
  return fixture.element.querySelector<HTMLButtonElement>(`.files button[data-path="${path}"]`);
}
/** Picks `label` in the tree's own menu, or in that of the row at `path`. */
async function pickIn(canvasElement: HTMLElement, label: string, path?: string) {
  const state = mounted(canvasElement);
  const at =
    path === undefined
      ? state.element.querySelector<HTMLElement>(".file-find")
      : row(state, path)?.closest<HTMLElement>(".file-row");
  if (!at) throw new Error(`No row of ${path}`);
  const dots = at.querySelector<HTMLElement>(':scope > .icon-button[title*="ore"]');
  if (!dots) throw new Error("No button for its menu");
  dots.click();
  const menu = within(document.querySelector(".context-menu") as HTMLElement);
  await userEvent.click(menu.getByRole("menuitem", { name: new RegExp(`^${label}(?! path)`) }));
}
async function createForm(context: StoryContext, kind = "New file") {
  const state = mounted(context.canvasElement);
  const canvas = within(context.canvasElement);
  await waitFor(() => expect(row(state, `${ROOT}/seed.txt`)).not.toBeNull());
  await pickIn(context.canvasElement, kind);
  const name = canvas.getByRole("textbox", { name: "Name" });
  return { state, canvas, name };
}
export const DirectoryClickChoosesBase: StoryObj = {
  name: "Click chooses creation folder without focus",
  render: () => fixture("normal"),
  play: async (context) => {
    const state = mounted(context.canvasElement);
    const canvas = within(context.canvasElement);
    await waitFor(() => expect(row(state, `${ROOT}/clicked`)).not.toBeNull());
    (state.element.querySelector('.file-find input[type="search"]') as HTMLInputElement).focus();
    // HTMLElement.click reproduces browsers which do not focus a button on pointer activation.
    expect(document.activeElement?.getAttribute("data-path")).not.toBe(`${ROOT}/clicked`);
    (row(state, `${ROOT}/clicked`) as HTMLButtonElement).click();
    await pickIn(context.canvasElement, "New file");
    await userEvent.type(canvas.getByRole("textbox", { name: "Name" }), "child.txt");
    await userEvent.click(canvas.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(state.calls).toHaveLength(1));
    expect(state.calls[0]?.folder).toBe(`${ROOT}/clicked`);
    expect(state.calls[0]?.path).toBe(`${ROOT}/clicked/child.txt`);
    complete(state);
  },
};
export const RowsShownInFileManager: StoryObj = {
  name: "A row's menu shows it in the file manager",
  render: () => fixture("normal"),
  play: async (context) => {
    const state = mounted(context.canvasElement);
    await waitFor(() => expect(row(state, `${ROOT}/seed.txt`)).not.toBeNull());
    await pickIn(context.canvasElement, "Show in Finder", `${ROOT}/seed.txt`);
    await pickIn(context.canvasElement, "Open in Finder", `${ROOT}/clicked`);
    expect(state.operations).toEqual([
      ["reveal", `${ROOT}/seed.txt`],
      ["reveal", `${ROOT}/clicked`],
    ]);
    complete(state);
  },
};
export const EscapeReturnsCreationToRoot: StoryObj = {
  name: "Escape clears the selection so creation returns to the root",
  render: () => fixture("normal"),
  play: async (context) => {
    const state = mounted(context.canvasElement);
    const canvas = within(context.canvasElement);
    await waitFor(() => expect(row(state, `${ROOT}/clicked`)).not.toBeNull());
    await userEvent.click(row(state, `${ROOT}/clicked`) as HTMLButtonElement);
    await userEvent.keyboard("{Escape}");
    expect(row(state, `${ROOT}/clicked`)?.classList.contains("active")).toBe(false);
    state.work.emit(state.work.folders);
    await waitFor(() => expect(document.activeElement).toBe(row(state, `${ROOT}/clicked`)));
    expect(row(state, `${ROOT}/clicked`)?.classList.contains("active")).toBe(false);
    await pickIn(context.canvasElement, "New file");
    expect(canvas.getByText(`Create in ${ROOT}`)).toBeVisible();
    await userEvent.type(canvas.getByRole("textbox", { name: "Name" }), "top.txt");
    await userEvent.click(canvas.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(state.calls).toHaveLength(1));
    expect(state.calls[0]?.folder).toBe(ROOT);
    complete(state);
  },
};
export const StaleSnapshotDoesNotLoseReveal: StoryObj = {
  name: "Stale snapshot does not lose nested reveal",
  render: () => fixture("stale"),
  play: async (context) => {
    const { state, canvas, name } = await createForm(context);
    state.work.auto = false;
    await userEvent.type(name, "new-parent/leaf.txt");
    await userEvent.click(canvas.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(name.getClientRects()).toHaveLength(0));
    expect(state.calls[0]?.path).toBe(`${ROOT}/new-parent/leaf.txt`);
    // The still-in-flight old root listing knows nothing about the just-created ancestor.
    state.work.emit(state.work.folders);
    const fresh = new Map(state.work.folders);
    fresh.set(
      ROOT,
      listed([
        { name: "clicked", directory: true },
        { name: "seed.txt", directory: false },
        { name: "new-parent", directory: true },
      ]),
    );
    fresh.set(`${ROOT}/new-parent`, listed([{ name: "leaf.txt", directory: false }]));
    state.work.emit(fresh);
    await waitFor(() => expect(row(state, `${ROOT}/new-parent/leaf.txt`)).not.toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(row(state, `${ROOT}/new-parent/leaf.txt`)),
    );
    expect(state.work.looks.some((paths) => paths.includes(`${ROOT}/new-parent`))).toBe(true);
    complete(state);
  },
};
export const FullWatchReportsUnrevealedCreation: StoryObj = {
  name: "Full folder watch reports unrevealed creation",
  render: () => fixture("capacity"),
  play: async (context) => {
    const state = mounted(context.canvasElement);
    const canvas = within(context.canvasElement);
    for (let index = 0; index < MAX_FOLDERS - 1; index++) {
      const path = `${ROOT}/folder-${String(index).padStart(2, "0")}`;
      await waitFor(() => expect(row(state, path)).not.toBeNull());
      (row(state, path) as HTMLButtonElement).click();
      await waitFor(() => expect(state.work.looks.at(-1)).toHaveLength(index + 2));
    }
    expect(state.work.looks.at(-1)).toHaveLength(MAX_FOLDERS);
    await pickIn(context.canvasElement, "New file");
    const name = canvas.getByRole("textbox", { name: "Name" });
    await userEvent.type(name, "one-more-parent/leaf.txt");
    await userEvent.click(canvas.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(name.getClientRects()).toHaveLength(0));
    expect(state.calls).toHaveLength(1);
    await waitFor(() => {
      const text = state.element.querySelector(".files .list-row.note")?.textContent ?? "";
      expect(text).toMatch(/created/i);
      expect(text).toMatch(/reveal/i);
      expect(text).toMatch(/cannot|could not|close.*folder/i);
    });
    complete(state);
  },
};
export const Form: StoryObj = {
  name: "New directory form",
  render: () => fixture("normal"),
  play: async (context) => {
    const { state, name } = await createForm(context, "New directory");
    await userEvent.type(name, "日本語/notes");
    expect((name as HTMLInputElement).value).toBe("日本語/notes");
    expect(state.element.querySelector(".file-create-destination")?.textContent).toBe(
      `Create in ${ROOT}`,
    );
    complete(state);
  },
};
export const RefusedName: StoryObj = {
  name: "Refused name remains editable",
  render: () => fixture("refused"),
  play: async (context) => {
    const { state, canvas, name } = await createForm(context);
    await userEvent.type(name, "existing-日本語.txt");
    await userEvent.click(canvas.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(canvas.getByRole("alert").textContent).toContain("already exists"));
    expect((name as HTMLInputElement).value).toBe("existing-日本語.txt");
    expect((name as HTMLInputElement).disabled).toBe(false);
    expect(canvas.getByRole("button", { name: "Cancel" })).not.toBeDisabled();
    complete(state);
  },
};

export const HiddenViewRetainsCreatedAncestors: StoryObj = {
  name: "Hidden view retains created ancestors",
  render: () => fixture("stale"),
  play: async (context) => {
    const { state, canvas, name } = await createForm(context);
    state.work.auto = false;
    await userEvent.type(name, "hidden-parent/leaf.txt");
    await userEvent.click(canvas.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(name.getClientRects()).toHaveLength(0));
    expect(state.calls[0]?.path).toBe(`${ROOT}/hidden-parent/leaf.txt`);
    const otherView = tabOf(state.element, "Overview");
    otherView.click();
    otherView.focus();
    state.work.emit(state.work.folders);
    expect(state.element.querySelector(".files")?.checkVisibility()).toBe(false);
    expect(document.activeElement).toBe(otherView);
    tabOf(state.element, "Files").click();
    const fresh = new Map(state.work.folders);
    fresh.set(
      ROOT,
      listed([
        { name: "clicked", directory: true },
        { name: "seed.txt", directory: false },
        { name: "hidden-parent", directory: true },
      ]),
    );
    fresh.set(`${ROOT}/hidden-parent`, listed([{ name: "leaf.txt", directory: false }]));
    state.work.emit(fresh);
    await waitFor(() => expect(row(state, `${ROOT}/hidden-parent/leaf.txt`)).not.toBeNull());
    expect(row(state, `${ROOT}/hidden-parent/leaf.txt`)?.getClientRects().length).toBeGreaterThan(
      0,
    );
    expect(state.work.looks.some((paths) => paths.includes(`${ROOT}/hidden-parent`))).toBe(true);
    complete(state);
  },
};

export const MarkCopyPasteAndTrash: StoryObj = {
  name: "Marked files are copied, pasted and trashed together",
  render: () => fixture("normal"),
  play: async (context) => {
    const state = mounted(context.canvasElement);
    const seed = `${ROOT}/seed.txt`;
    const clicked = `${ROOT}/clicked`;
    await waitFor(() => expect(row(state, seed)).not.toBeNull());
    await pickIn(context.canvasElement, "Mark", seed);
    await waitFor(() => expect(row(state, seed)?.classList.contains("marked")).toBe(true));
    await pickIn(context.canvasElement, "Copy", seed);
    await waitFor(() => expect(row(state, seed)?.classList.contains("marked")).toBe(false));
    expect(state.copied.system).toEqual([seed]);
    await pickIn(context.canvasElement, "Paste here", clicked);
    await waitFor(() =>
      expect(state.operations).toContainEqual(["transfer", [seed], clicked, false]),
    );
    await waitFor(() =>
      expect(state.element.querySelector(".files .list-row.note")?.textContent).toBe(
        `Copied seed.txt into ${clicked}`,
      ),
    );

    // What another program copied since is what is pasted.
    state.copied.system = ["/elsewhere/photo.png"];
    await pickIn(context.canvasElement, "Paste here", clicked);
    await waitFor(() =>
      expect(state.operations.splice(1)).toEqual([
        ["transfer", ["/elsewhere/photo.png"], clicked, false],
      ]),
    );

    await pickIn(context.canvasElement, "Move to the trash", seed);
    const asking = state.element.querySelector(".file-ask") as HTMLElement;
    expect(within(asking).getByText("Move seed.txt to the trash?")).toBeVisible();
    expect(state.operations).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    expect(asking.hidden).toBe(true);
    expect(state.operations).toHaveLength(1);
    await pickIn(context.canvasElement, "Move to the trash", seed);
    await userEvent.keyboard("t");
    await waitFor(() => expect(state.operations).toContainEqual(["trash", [seed]]));
    await waitFor(() => expect(asking.hidden).toBe(true));
    complete(state);
  },
};

export const ARowActsForItself: StoryObj = {
  name: "A row's menu acts on that row, whatever else is marked",
  render: () => fixture("normal"),
  play: async (context) => {
    const state = mounted(context.canvasElement);
    const seed = `${ROOT}/seed.txt`;
    const clicked = `${ROOT}/clicked`;
    await waitFor(() => expect(row(state, seed)).not.toBeNull());
    await pickIn(context.canvasElement, "Mark", clicked);
    await pickIn(context.canvasElement, "Move to the trash", seed);
    await userEvent.keyboard("t");
    await waitFor(() => expect(state.operations).toEqual([["trash", [seed]]]));
    complete(state);
  },
};

export const RowMenu: StoryObj = {
  name: "A directory's menu",
  render: () => fixture("normal"),
  play: async (context) => {
    const state = mounted(context.canvasElement);
    await waitFor(() => expect(row(state, `${ROOT}/clicked`)).not.toBeNull());
    const at = row(state, `${ROOT}/clicked`) as HTMLButtonElement;
    const { left, bottom } = at.getBoundingClientRect();
    at.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, clientX: left + 60, clientY: bottom }),
    );
    expect(document.querySelector(".context-menu")).toBeVisible();
    complete(state);
  },
};

export const ChangedFilesAreMarked: StoryObj = {
  name: "Changed files are marked with their letter, their folders with a dot",
  render: () => {
    const element = fixture("normal");
    const state = fixtures.get(element) as Fixture;
    state.work.repository = {
      path: ROOT,
      look: { at: "files" },
      root: ROOT.slice(0, ROOT.lastIndexOf("/")),
      vcs: "git",
      shown: {
        state: "files",
        changes: [
          { status: " M", path: "next-Adroit/seed.txt" },
          { status: "??", path: "next-Adroit/clicked/existing.txt" },
          { status: " M", path: "elsewhere.txt" },
        ],
      },
    };
    return element;
  },
  play: async (context) => {
    const state = mounted(context.canvasElement);
    await waitFor(() => expect(row(state, `${ROOT}/seed.txt`)).not.toBeNull());
    const mark = (path: string) =>
      row(state, path)?.querySelector(".file-change-mark")?.textContent ?? null;
    await waitFor(() => expect(mark(`${ROOT}/seed.txt`)).toBe("M"));
    expect(mark(`${ROOT}/clicked`)).toBe("•");
    expect(
      state.work.sights.some(
        (sight) => sight.repository?.path === ROOT && sight.repository.look.at === "files",
      ),
    ).toBe(true);
    tabOf(state.element, "Overview").click();
    expect(state.work.sights.at(-1)).toEqual({ folders: [], repository: undefined });
    tabOf(state.element, "Files").click();
    await waitFor(() => expect(mark(`${ROOT}/seed.txt`)).toBe("M"));
    complete(state);
  },
};
