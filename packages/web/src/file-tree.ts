// A tree of a folder's files, kept up to date on the `work` stream: each
// folder the user opens is added to the sight, and closing it takes it out.

import type { JsonChannel } from "./sessions.ts";
import { type Folders, mayOpen, plainFolder, stillOpen, treeRows, watchWork } from "./work.ts";

export interface FileTree {
  readonly element: HTMLElement;
  /** Shows the tree and watches what it lists again. */
  show(): void;
  /** Hides the tree and watches nothing while it is hidden. */
  hide(): void;
  close(): void;
}

/** The tree of `folder`, read through `stream` while it is shown; `opened` is told of each file clicked. */
export function fileTree(
  stream: JsonChannel,
  folder: string,
  opened: (path: string) => void,
): FileTree {
  const root = plainFolder(folder);
  let notice: string | null = null;
  const element = document.createElement("aside");
  element.className = "files";
  let open = new Set<string>();
  let folders: Folders = new Map();
  const watch = watchWork(stream, (shown) => {
    folders = shown;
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
  const draw = () => {
    const shown = treeRows(root, open, folders).map((row) => {
      const button = document.createElement("button");
      button.style.paddingLeft = `${0.5 + row.depth * 1.1}em`;
      button.title = row.path;
      if (row.note) {
        button.className = "row note";
        button.textContent = row.name;
        return button;
      }
      const mark = row.directory ? (row.open ? "▾ " : "▸ ") : "  ";
      button.textContent = `${mark}${row.name}`;
      const classes = ["row", row.directory ? "folder" : "file"];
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
        Object.assign(document.createElement("p"), { className: "row note", textContent: notice }),
      );
    for (const row of shown) rows.append(row);
    element.replaceChildren(rows);
  };
  look();
  draw();
  return {
    element,
    show() {
      element.hidden = false;
      look();
    },
    hide() {
      element.hidden = true;
      watch.look({ folders: [] });
    },
    close: () => watch.close(),
  };
}
