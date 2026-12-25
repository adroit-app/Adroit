// A tree of a folder's files, kept up to date on the `work` stream: each
// folder the user opens is added to the sight, and closing it takes it out.

import { answerByKeys } from "./answer-keys.ts";
import { type Choice, showContextMenu } from "./context-menu.ts";
import { askedWhere, element as dom, type OpenWhere, shiftSelectsNothing } from "./dom.ts";
import {
  type CreateEntry,
  creationFolder,
  keepCreatedParents,
  revealParents,
  type SelectedEntry,
} from "./file-creation.ts";
import { changeAt, changeMarks, HOLDS_CHANGE } from "./file-marks.ts";
import { type FileAct, type FileChoice, rowChoices, treeChoices } from "./file-menu.ts";
import {
  chosenPaths,
  countedName,
  type EntryOperations,
  progressNotice,
  toggledMark,
  transferNotice,
  trashNotice,
} from "./file-operations.ts";
import { findFiles } from "./find.ts";
import type { FileReply } from "./folders.ts";
import { type IconName, icon } from "./icons.ts";
import { keysIn } from "./keys.ts";
import type { Reveal } from "./row-menu.ts";
import {
  type FileChange,
  type Folders,
  mayOpen,
  plainFolder,
  type Repository,
  treeRows,
  type WorkWatch,
} from "./work.ts";

export interface FileTree {
  readonly element: HTMLElement;
  /** Shows the tree and watches what it lists again. */
  show(): void;
  /** Hides the tree and watches nothing while it is hidden. */
  hide(): void;
}

/** What a tree reaches outside itself. */
export interface TreeReach {
  /** How the diff of a changed file is shown, if it can be now. */
  changes?(): ((change: FileChange) => void) | undefined;
  /** Starts a session or a terminal in a folder. */
  starts?: { session(folder: string): void; terminal(folder: string): void };
  /** Shows its rows in the system's file manager, where they are on this machine. */
  reveal?: Reveal;
}

/**
 * The tree of `folder`, read through `watch` while it is shown; `opened` is
 * told of each file clicked and where it is to open. A file of the folder's repository may be found
 * by name instead, among those `find` lists.
 */
export function fileTree(
  watch: WorkWatch,
  folder: string,
  opened: (path: string, where: OpenWhere) => void,
  find: () => Promise<FileReply>,
  create?: CreateEntry,
  operate?: EntryOperations,
  reach: TreeReach = {},
): FileTree {
  const root = plainFolder(folder);
  let selected: SelectedEntry | undefined;
  let pending: string | undefined;
  let revealing: string | undefined;
  let restoring = false;
  let notice: string | null = null;
  let marked = new Set<string>();
  const element = document.createElement("aside");
  element.className = "files";
  const search = document.createElement("input");
  search.type = "search";
  search.placeholder = "Find a file";
  search.className = "filter-field-input";
  search.spellcheck = false;
  const field = document.createElement("label");
  field.className = "filter-field";
  field.append(icon("search", 13), search);
  const list = document.createElement("div");
  list.className = "list-rows";
  shiftSelectsNothing(list, "button");
  const pick = (entry: SelectedEntry | undefined) => {
    selected = entry;
    if (pending !== entry?.path) pending = undefined;
    for (const row of list.querySelectorAll<HTMLElement>("button[data-path]")) {
      row.classList.toggle("active", row.dataset.path === entry?.path);
    }
  };
  list.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || selected === undefined) return;
    event.preventDefault();
    pick(undefined);
  });
  const more = iconButton("dots", "New file, paste and more", () => under(more, treeMenu()));
  element.append(dom("div", { className: "file-find" }, field, more), list);
  let does: Partial<Record<FileAct, () => void>> = {};
  const creating = dom("div", { className: "file-create", hidden: true });
  if (create !== undefined) {
    element.insertBefore(creating, list);
    let leave: (() => string | undefined) | undefined;
    const begin = (directory: boolean) => {
      const written = creating.hidden ? "" : leave?.();
      if (written === undefined) return;
      pending = undefined;
      const back = document.activeElement;
      const destination = creationFolder(root, selected);
      const name = dom("input", { type: "text", spellcheck: false, autocomplete: "off" });
      name.value = written;
      const problem = dom("p", { role: "alert", className: "file-create-problem", hidden: true });
      const save = dom("button", { type: "button", className: "settings-button" }, "Create");
      const cancel = dom("button", { type: "button", className: "settings-button" }, "Cancel");
      let busy = false;
      const close = () => {
        if (busy) return;
        creating.hidden = true;
        creating.replaceChildren();
        if (back instanceof HTMLElement && back.isConnected) back.focus();
        else more.focus();
      };
      // Asked for again elsewhere, the name written goes along.
      leave = () => (busy ? undefined : name.value);
      const submit = async () => {
        if (busy) return;
        if (name.value === "") {
          problem.hidden = false;
          problem.textContent = "A name is required";
          name.focus();
          return;
        }
        busy = true;
        save.disabled = cancel.disabled = name.disabled = true;
        problem.hidden = true;
        try {
          const reply = await create(destination, name.value, directory);
          if (reply.op !== "created") {
            throw new Error(
              reply.op === "refused" ? reply.reason : "The machine did not confirm creation",
            );
          }
          busy = false;
          close();
          search.value = "";
          listed = found = undefined;
          selected = { path: reply.path, directory: reply.directory };
          const reveal = revealParents(root, reply.path, open);
          if (reveal !== undefined) {
            open = reveal;
            pending = reply.path;
            revealing = reply.path;
            notice = `Created ${reply.path}`;
          } else {
            pending = undefined;
            revealing = undefined;
            notice = `Created ${reply.path}, but cannot reveal it here. Close a folder or open its parent to see it.`;
          }
          look();
          draw();
        } catch (error: unknown) {
          busy = false;
          save.disabled = cancel.disabled = name.disabled = false;
          problem.textContent = String(error instanceof Error ? error.message : error);
          problem.hidden = false;
          name.focus();
        }
      };
      save.addEventListener("click", () => void submit());
      cancel.addEventListener("click", close);
      name.addEventListener("keydown", (event) => {
        if (event.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          void submit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      });
      creating.replaceChildren(
        dom("p", { className: "file-create-destination" }, `Create in ${destination}`),
        dom("label", {}, "Name", name),
        problem,
        dom("div", { className: "file-create-actions" }, save, cancel),
      );
      creating.hidden = false;
      name.focus();
    };
    does.file = () => begin(false);
    does.directory = () => begin(true);
    element.addEventListener("adroit-create-entry", (event) => {
      if (event instanceof CustomEvent && typeof event.detail === "boolean") begin(event.detail);
    });
  }
  list.addEventListener("contextmenu", (event) => {
    const path =
      event.target instanceof Element
        ? event.target.closest(".file-row")?.querySelector<HTMLElement>("[data-path]")?.dataset.path
        : undefined;
    const entry = path === undefined ? undefined : entries.get(path);
    event.preventDefault();
    showContextMenu(event.clientX, event.clientY, entry ? rowMenu(entry) : treeMenu());
  });
  // Listed once each time the tree is shown, when first searched.
  let listed: Promise<FileReply> | undefined;
  let found: FileReply | undefined;
  search.addEventListener("input", () => {
    pending = undefined;
    if (search.value.trim() !== "" && listed === undefined) {
      const listing = find();
      listed = listing;
      void listing.then(
        (reply) => {
          if (listed !== listing) return;
          found = reply;
          draw();
        },
        (error: unknown) => {
          if (listed !== listing) return;
          // Listed again on the next search: the stream may answer then.
          listed = undefined;
          found = { op: "refused", reason: `The files cannot be listed: ${String(error)}` };
          draw();
        },
      );
    }
    draw();
  });
  let open = new Set<string>();
  let folders: Folders = new Map();
  let changed = new Map<string, string>();
  let repository: Repository | undefined;
  watch.watch((shown) => {
    folders = shown.folders;
    repository = shown.repository;
    changed = changeMarks(root, repository);
    const still = keepCreatedParents(root, revealing, open, folders);
    if (still.size !== open.size) {
      open = still;
      look();
    }
    draw();
  });
  const look = () => {
    if (!element.hidden)
      watch.look({
        folders: [root, ...open],
        repository: { path: root, look: { at: "files" } },
      });
  };
  const toggle = (path: string) => {
    if (open.has(path)) {
      for (const inner of open)
        if (inner === path || inner.startsWith(`${path}/`)) open.delete(inner);
      notice = null;
    } else if (mayOpen(open)) open.add(path);
    else notice = "Close a folder to open another";
    look();
    draw();
  };
  const results = (): Node[] => {
    if (found === undefined) return [note("Listing the files…")];
    if (found.op !== "found")
      return [note(found.op === "refused" ? found.reason : "The files cannot be listed")];
    const root = found.root;
    const { found: files, more: unlisted } = findFiles(found.files, search.value);
    if (files.length === 0)
      return [
        note(
          found.truncated
            ? "No file matches among those listed; only part of the files is listed"
            : "No file matches",
        ),
      ];
    const rows: Node[] = files.map((file) => {
      const path = `${root}/${file}`;
      const button = document.createElement("button");
      button.className = "list-row row file";
      button.title = path;
      button.dataset.path = path;
      if (marked.has(path)) button.classList.add("marked");
      button.append(icon("file", 14), named(file), ...changeMark(path));
      return rowOf(button, { path, directory: false });
    });
    if (unlisted > 0) rows.push(note(`…and ${unlisted} more; type more to narrow them`));
    else if (found.truncated) rows.push(note("Only part of the files is listed"));
    return rows;
  };
  const draw = () => {
    // Drawn again when shown: the work stream keeps telling while it is hidden.
    if (element.hidden) return;
    entries.clear();
    const active = document.activeElement;
    const restoreFocus =
      active instanceof HTMLElement && list.contains(active)
        ? (active.dataset.path ?? selected?.path)
        : undefined;
    if (search.value.trim() !== "") {
      list.replaceChildren(...(notice === null ? [] : [note(notice)]), ...results());
      return;
    }
    const shown = treeRows(root, open, folders).map((row) => {
      const button = document.createElement("button");
      button.style.paddingLeft = `${8 + row.depth * 14}px`;
      button.title = row.path;
      if (row.note) {
        button.className = "list-row row note";
        button.textContent = row.name;
        return button;
      }
      const chevron = icon("chevron-right", 12);
      chevron.classList.add("chevron");
      if (!row.directory) chevron.style.visibility = "hidden";
      button.append(
        chevron,
        icon(row.directory ? (row.open ? "folder-open" : "folder") : "file", 14),
        named(row.name),
        ...changeMark(row.path),
      );
      const classes = ["list-row", "row", row.directory ? "folder" : "file"];
      button.dataset.path = row.path;
      if (selected?.path === row.path) classes.push("active");
      if (row.open) classes.push("open");
      if (row.name.startsWith(".")) classes.push("hidden");
      if (marked.has(row.path)) classes.push("marked");
      button.className = classes.join(" ");
      return rowOf(button, { path: row.path, directory: row.directory });
    });
    // Appended one by one: a tree may hold more rows than a call takes
    // arguments.
    const rows = document.createDocumentFragment();
    if (notice !== null)
      rows.append(
        Object.assign(document.createElement("p"), {
          className: "list-row row note",
          textContent: notice,
        }),
      );
    for (const row of shown) rows.append(row);
    list.replaceChildren(rows);
    const listedRows = [...list.querySelectorAll<HTMLButtonElement>("button[data-path]")];
    if (listedRows.some((row) => row.dataset.path === revealing)) revealing = undefined;
    const target = pending ?? restoreFocus;
    const focus = listedRows.find((row) => row.dataset.path === target);
    if (focus !== undefined && element.isConnected && element.getClientRects().length > 0) {
      // Focus that only returns to its row leaves an unselected row unselected.
      restoring = target !== pending;
      focus.focus();
      restoring = false;
      if (target === pending) pending = undefined;
    }
  };
  /** The entries drawn, by path. */
  const entries = new Map<string, SelectedEntry>();
  /** A row: the entry's button, and those of what is done to it. */
  const rowOf = (button: HTMLButtonElement, entry: SelectedEntry): HTMLElement => {
    entries.set(entry.path, entry);
    button.addEventListener("focus", () => {
      if (!restoring) pick(entry);
    });
    button.addEventListener("click", (event) => {
      pick(entry);
      if (entry.directory) toggle(entry.path);
      else opened(entry.path, askedWhere(event));
    });
    const acts: HTMLElement[] = [];
    if (entry.directory && does.file !== undefined)
      acts.push(
        iconButton("plus", "New file here", () => {
          pick(entry);
          does.file?.();
        }),
      );
    const dots = iconButton("dots", "More", () => {
      pick(entry);
      under(dots, rowMenu(entry));
    });
    return dom("div", { className: "file-row" }, button, ...acts, dots);
  };
  const abilities = () => ({
    creates: does.file !== undefined,
    operates: operate !== undefined,
    held: operate?.clipboard.mayHold ?? false,
    starts: reach.starts !== undefined,
    ...(reach.reveal ? { reveal: reach.reveal.label } : {}),
  });
  const choices = (offered: FileChoice[], run: (act: FileAct) => void): Choice[] =>
    offered.map(({ act, action, ...choice }) => {
      const keys = action && keysIn(action, "files");
      return { ...choice, ...(keys ? { keys } : {}), run: () => run(act) };
    });
  const treeMenu = () => {
    // Closing the menu returns the focus to the row it was on, which selects
    // the row again after Escape cleared it.
    const chosen = selected;
    return choices(treeChoices(abilities()), (act) => {
      pick(chosen);
      does[act]?.();
    });
  };
  const rowMenu = (entry: SelectedEntry) => {
    const { path, directory } = entry;
    const change = directory ? undefined : changeAt(path, repository);
    const showChange = change && reach.changes?.();
    const row = {
      directory,
      changed: showChange !== undefined,
      marked: marked.has(path),
      marks: marked.size,
    };
    return choices(rowChoices(row, abilities()), (act) => {
      pick(entry);
      if (act === "open") opened(path, "here");
      else if (act === "tab") opened(path, "tab");
      else if (act === "changes") change && showChange?.(change);
      else if (act === "session") reach.starts?.session(path);
      else if (act === "terminal") reach.starts?.terminal(path);
      else if (act === "reveal") reach.reveal?.show(path);
      else if (act === "path")
        void navigator.clipboard.writeText(path).then(
          () => tell(`Copied ${path}`),
          (error: unknown) => tell(`Nothing was copied: ${String(error)}`),
        );
      else {
        // What is pressed is what is acted on, whatever else is marked.
        if ((act === "copy" || act === "move" || act === "trash") && !marked.has(path))
          marked = new Set();
        does[act]?.();
      }
    });
  };
  const tell = (text: string) => {
    notice = text;
    draw();
  };
  const note = (text: string) =>
    Object.assign(document.createElement("p"), {
      className: "list-row row note",
      textContent: text,
    });
  const named = (text: string) =>
    Object.assign(document.createElement("span"), {
      className: "list-row-name",
      textContent: text,
    });
  const changeMark = (path: string): Node[] => {
    const mark = changed.get(path);
    if (mark === undefined) return [];
    return [
      dom(
        "span",
        {
          className: "file-change-mark",
          title: mark === HOLDS_CHANGE ? "Holds a change" : `Changed: ${mark}`,
        },
        mark,
      ),
    ];
  };
  function operations(operate: EntryOperations) {
    const asking = dom("div", { className: "file-create file-ask", hidden: true });
    element.insertBefore(asking, list);
    // Asked in the tree rather than in a browser dialog, which would stop
    // the whole page until answered.
    const ask = (question: string, yes: string, then: () => Promise<void>) => {
      const go = dom("button", { type: "button", className: "settings-button" }, yes);
      const cancel = dom("button", { type: "button", className: "settings-button" }, "Cancel");
      const back = document.activeElement;
      const close = () => {
        asking.hidden = true;
        asking.replaceChildren();
        if (back instanceof HTMLElement && back.isConnected) back.focus();
      };
      go.addEventListener("click", () => {
        go.disabled = cancel.disabled = true;
        void then().finally(close);
      });
      cancel.addEventListener("click", close);
      const actions = dom("div", { className: "file-create-actions" }, go, cancel);
      answerByKeys(actions, go, cancel);
      asking.replaceChildren(dom("p", { className: "file-create-destination" }, question), actions);
      asking.hidden = false;
      go.focus();
    };
    const hold = (moving: boolean) => {
      const paths = chosenPaths(marked, selected);
      if (paths.length === 0) return tell("Select a file or directory first");
      const kept = `${moving ? "Cut" : "Copied"} ${countedName(paths)}; paste it in a folder`;
      marked = new Set();
      tell(kept);
      operate.clipboard
        .hold({ machine: operate.machine, paths, moving })
        .catch((error: unknown) => {
          if (notice === kept)
            tell(`${kept}; the system's clipboard did not take it: ${reasonOf(error)}`);
        });
    };
    const paste = async () => {
      const folder = creationFolder(root, selected);
      const clip = await operate.clipboard.held();
      if (clip === undefined) return tell("Copy or cut a file or directory first");
      const run = async () => {
        let told = 0;
        try {
          const reply = await operate.transfer(clip, folder, (bytes) => {
            // Told now and then: each telling draws the tree again.
            if (Date.now() - told < 500) return;
            told = Date.now();
            tell(progressNotice(clip, bytes));
          });
          if (clip.moving) operate.clipboard.moved(clip, reply);
          tell(transferNotice(reply, clip.moving));
        } catch (error: unknown) {
          tell(reasonOf(error));
        }
      };
      if (!clip.moving) return void run();
      const name = countedName(clip.paths);
      const from = operate.called(clip.machine);
      ask(
        clip.machine === operate.machine
          ? `Move ${name} into ${folder}?`
          : `Move ${name} from ${from} into ${folder}? On ${from}, ${clip.paths.length === 1 ? "it goes" : "they go"} to the trash.`,
        "Move",
        run,
      );
    };
    const trash = () => {
      const paths = chosenPaths(marked, selected);
      if (paths.length === 0) return tell("Select a file or directory first");
      ask(`Move ${countedName(paths)} to the trash?`, "Trash", async () => {
        try {
          const reply = await operate.trash(paths);
          if (reply.op === "trashed") {
            marked = new Set();
            if (selected !== undefined && reply.paths.includes(selected.path)) selected = undefined;
          }
          tell(trashNotice(reply));
        } catch (error: unknown) {
          tell(reasonOf(error));
        }
      });
    };
    const mark = () => {
      if (selected === undefined) return tell("Select a file or directory first");
      marked = toggledMark(marked, selected.path);
      draw();
    };
    does = {
      ...does,
      mark,
      copy: () => hold(false),
      move: () => hold(true),
      paste: () => void paste(),
      trash,
    };
    element.addEventListener("adroit-file-operation", (event) => {
      if (!(event instanceof CustomEvent)) return;
      const name: unknown = event.detail;
      if (name === "cut") does.move?.();
      else if (name === "mark" || name === "copy") does[name]?.();
      else if (name === "paste" || name === "trash") does[name]?.();
    });
  }
  if (operate !== undefined) operations(operate);
  does.again = () => {
    listed = found = undefined;
    notice = null;
    if (search.value.trim() !== "") search.dispatchEvent(new Event("input"));
    // Looked away from first: the machine reads nothing anew for a sight it already has.
    watch.look({ folders: [], repository: undefined });
    look();
  };
  look();
  draw();
  return {
    element,
    show() {
      element.hidden = false;
      listed = undefined;
      found = undefined;
      if (search.value.trim() !== "") search.dispatchEvent(new Event("input"));
      draw();
      look();
    },
    hide() {
      element.hidden = true;
      pending = undefined;
      watch.look({ folders: [], repository: undefined });
    },
  };
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function iconButton(name: IconName, title: string, clicked: () => void): HTMLButtonElement {
  const button = dom(
    "button",
    { type: "button", className: "icon-button", title, ariaLabel: title },
    icon(name, 14),
  );
  button.addEventListener("click", clicked);
  return button;
}

/** Shows `choices` under `button`. */
function under(button: HTMLElement, choices: readonly Choice[]): void {
  const at = button.getBoundingClientRect();
  showContextMenu(at.right, at.bottom + 2, choices);
}
