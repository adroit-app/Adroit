// A tree of a folder's files, kept up to date on the `work` stream: each
// folder the user opens is added to the sight, and closing it takes it out.

import { findFiles } from "./find.ts";
import type { FileReply } from "./folders.ts";
import { icon } from "./icons.ts";
import { type Folders, mayOpen, plainFolder, stillOpen, treeRows, type WorkWatch } from "./work.ts";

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
): FileTree {
  const root = plainFolder(folder);
  let notice: string | null = null;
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
  element.append(field, list);
  // Listed once each time the tree is shown, when first searched.
  let listed: Promise<FileReply> | undefined;
  let found: FileReply | undefined;
  search.addEventListener("input", () => {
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
  watch.watch((shown) => {
    folders = shown.folders;
    const still = stillOpen(root, open, folders);
    if (still.size !== open.size) {
      open = still;
      look();
    }
    draw();
  });
  const look = () => {
    if (!element.hidden) watch.look({ folders: [root, ...open] });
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
      button.title = file;
      button.append(icon("file", 14), named(file));
      button.addEventListener("click", () => opened(`${root}/${file}`));
      return button;
    });
    if (more > 0) rows.push(note(`…and ${more} more; type more to narrow them`));
    else if (found.truncated) rows.push(note("Only part of the files is listed"));
    return rows;
  };
  const draw = () => {
    // Drawn again when shown: the work stream keeps telling while it is hidden.
    if (element.hidden) return;
    if (search.value.trim() !== "") {
      list.replaceChildren(...results());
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
      );
      const classes = ["list-row", "row", row.directory ? "folder" : "file"];
      if (row.open) classes.push("open");
      if (row.name.startsWith(".")) classes.push("hidden");
      button.className = classes.join(" ");
      button.addEventListener("click", () => (row.directory ? toggle(row.path) : opened(row.path)));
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
      watch.look({ folders: [] });
    },
  };
}
