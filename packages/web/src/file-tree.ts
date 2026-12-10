// A tree of a folder's files, kept up to date on the `work` stream: each
// folder the user opens is added to the sight, and closing it takes it out.

import { findFiles } from "./find.ts";
import { changeMarks, HOLDS_CHANGE } from "./file-marks.ts";
import type { FileReply } from "./folders.ts";
import { icon } from "./icons.ts";
import { element as dom } from "./dom.ts";
import {
  creationFolder,
  keepCreatedParents,
  revealParents,
  type CreateEntry,
  type SelectedEntry,
} from "./file-creation.ts";
import {
  chosenPaths,
  countedName,
  type EntryOperations,
  leftToMove,
  toggledMark,
  transferNotice,
  trashNotice,
} from "./file-operations.ts";
import { type Folders, mayOpen, plainFolder, treeRows, type WorkWatch } from "./work.ts";

export interface FileTree {
  readonly element: HTMLElement;
  /** Shows the tree and watches what it lists again. */
  show(): void;
  /** Hides the tree and watches nothing while it is hidden. */
  hide(): void;
}

/**
 * The tree of `folder`, read through `watch` while it is shown; `opened` is
 * told of each file clicked. A file of the folder's repository may be found
 * by name instead, among those `find` lists.
 */
export function fileTree(
  watch: WorkWatch,
  folder: string,
  opened: (path: string) => void,
  find: () => Promise<FileReply>,
  create?: CreateEntry,
  operate?: EntryOperations,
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
  const pick = (button: HTMLButtonElement, entry: SelectedEntry) => {
    selected = entry;
    if (pending !== entry.path) pending = undefined;
    for (const row of list.querySelectorAll("button[data-path]")) {
      row.classList.toggle("active", row === button);
    }
  };
  list.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || selected === undefined) return;
    event.preventDefault();
    selected = undefined;
    pending = undefined;
    for (const row of list.querySelectorAll("button.active")) row.classList.remove("active");
  });
  element.append(field, list);
  const creating = dom("div", { className: "file-create", hidden: true });
  if (create !== undefined) {
    const addFile = dom("button", { type: "button", className: "settings-button" }, "New file");
    const addDirectory = dom(
      "button",
      { type: "button", className: "settings-button" },
      "New directory",
    );
    element.insertBefore(
      dom("div", { className: "file-create-actions" }, addFile, addDirectory),
      field,
    );
    element.insertBefore(creating, list);
    const begin = (directory: boolean) => {
      if (!creating.hidden) return;
      pending = undefined;
      const destination = creationFolder(root, selected);
      const name = dom("input", { type: "text", spellcheck: false, autocomplete: "off" });
      const problem = dom("p", { role: "alert", className: "file-create-problem", hidden: true });
      const save = dom("button", { type: "button", className: "settings-button" }, "Create");
      const cancel = dom("button", { type: "button", className: "settings-button" }, "Cancel");
      let busy = false;
      const close = () => {
        if (busy) return;
        creating.hidden = true;
        creating.replaceChildren();
        (directory ? addDirectory : addFile).focus();
      };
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
    addFile.addEventListener("click", () => begin(false));
    addDirectory.addEventListener("click", () => begin(true));
    element.addEventListener("adroit-create-entry", (event) => {
      if (event instanceof CustomEvent && typeof event.detail === "boolean") begin(event.detail);
    });
  }
  if (operate !== undefined) operations(operate);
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
  watch.watch((shown) => {
    folders = shown.folders;
    changed = changeMarks(root, shown.repository);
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
    const { found: files, more } = findFiles(found.files, search.value);
    if (files.length === 0)
      return [
        note(
          found.truncated
            ? "No file matches among those listed; only part of the files is listed"
            : "No file matches",
        ),
      ];
    const rows: Node[] = files.map((file) => {
      const button = document.createElement("button");
      button.className = "list-row row file";
      button.title = `${root}/${file}`;
      button.dataset.path = `${root}/${file}`;
      if (marked.has(`${root}/${file}`)) button.classList.add("marked");
      button.append(icon("file", 14), named(file));
      button.addEventListener("focus", () => {
        pick(button, { path: `${root}/${file}`, directory: false });
      });
      button.addEventListener("click", () => {
        pick(button, { path: `${root}/${file}`, directory: false });
        opened(`${root}/${file}`);
      });
      return button;
    });
    if (more > 0) rows.push(note(`…and ${more} more; type more to narrow them`));
    else if (found.truncated) rows.push(note("Only part of the files is listed"));
    return rows;
  };
  const draw = () => {
    // Drawn again when shown: the work stream keeps telling while it is hidden.
    if (element.hidden) return;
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
      button.addEventListener("focus", () => {
        if (!restoring) pick(button, { path: row.path, directory: row.directory });
      });
      button.addEventListener("click", () => {
        pick(button, { path: row.path, directory: row.directory });
        if (row.directory) toggle(row.path);
        else opened(row.path);
      });
      return button;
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
    const tell = (text: string) => {
      notice = text;
      draw();
    };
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
      asking.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      });
      asking.replaceChildren(
        dom("p", { className: "file-create-destination" }, question),
        dom("div", { className: "file-create-actions" }, go, cancel),
      );
      asking.hidden = false;
      go.focus();
    };
    const hold = (moving: boolean) => {
      const paths = chosenPaths(marked, selected);
      if (paths.length === 0) return tell("Select a file or directory first");
      operate.held.clip = { paths, moving };
      marked = new Set();
      tell(`${moving ? "Cut" : "Copied"} ${countedName(paths)}; paste it in a folder`);
    };
    const paste = () => {
      const clip = operate.held.clip;
      if (clip === undefined) return tell("Copy or cut a file or directory first");
      const folder = creationFolder(root, selected);
      const run = async () => {
        try {
          const reply = await operate.transfer(clip.paths, folder, clip.moving);
          if (clip.moving) operate.held.clip = leftToMove(clip, reply);
          tell(transferNotice(reply, clip.moving));
        } catch (error: unknown) {
          tell(String(error instanceof Error ? error.message : error));
        }
      };
      if (clip.moving) ask(`Move ${countedName(clip.paths)} into ${folder}?`, "Move", run);
      else void run();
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
          tell(String(error instanceof Error ? error.message : error));
        }
      });
    };
    const mark = () => {
      if (selected === undefined) return tell("Select a file or directory first");
      marked = toggledMark(marked, selected.path);
      draw();
    };
    const does = { mark, copy: () => hold(false), move: () => hold(true), paste, trash };
    const labels = { mark: "Mark", copy: "Copy", move: "Cut", paste: "Paste", trash: "Trash" };
    const buttons = (Object.keys(does) as (keyof typeof does)[]).map((name) => {
      const button = dom("button", { type: "button", className: "settings-button" }, labels[name]);
      button.dataset.operation = name;
      // Pressed without taking the focus, which keeps the row selected.
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => does[name]());
      return button;
    });
    element.insertBefore(dom("div", { className: "file-create-actions" }, ...buttons), field);
    element.addEventListener("adroit-file-operation", (event) => {
      if (!(event instanceof CustomEvent)) return;
      const name: unknown = event.detail;
      if (name === "mark" || name === "copy" || name === "move") does[name]();
      else if (name === "paste" || name === "trash") does[name]();
    });
  }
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
