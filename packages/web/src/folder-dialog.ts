// The folder chooser the start form opens: a dialog that walks the
// machine's folders and answers with the one chosen.

import { browse, type FolderOffers, type ListFolder, places, type ShownFolder } from "./folders.ts";

/** Where the chooser finds folders besides walking to them. */
export interface Sources {
  list: ListFolder;
  /** The sessions there are, whose folders are offered as recent ones. */
  sessions: ReadonlyArray<{ cwd: string; started: number }>;
  /** The repositories ghq keeps on the machine. */
  repositories: () => Promise<string[]>;
  /** Configured work folders and the roots that can be browsed. */
  folders?: () => Promise<FolderOffers>;
}

/** Asks the user for a folder on the machine, starting from `from`; null when they cancel. */
export function chooseFolder(sources: Sources, from: string): Promise<string | null> {
  const list = sources.list;
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "folders";
    let hidden = false;
    let shown: ShownFolder | undefined;
    // Only the latest move draws: one overtaken by a quicker click is dropped.
    let moves = 0;
    let repositories: string[] = [];
    let folders: string[] = [];
    let closed = false;
    let typed = "";
    const filter = document.createElement("input");
    filter.type = "search";
    filter.placeholder = "Find a recent folder or a repository";
    filter.className = "filter";
    filter.addEventListener("input", () => {
      typed = filter.value;
      drawPlaces();
    });
    const placesList = document.createElement("div");
    placesList.className = "places";
    const walker = document.createElement("div");
    walker.className = "walker";
    const sourceProblem = document.createElement("p");
    sourceProblem.className = "problem";
    sourceProblem.setAttribute("role", "status");
    const sourceLimit = document.createElement("p");
    sourceLimit.className = "source-limit";
    sourceLimit.setAttribute("role", "status");
    dialog.append(filter, placesList, sourceProblem, sourceLimit, walker);

    const done = (chosen: string | null) => {
      if (closed) return;
      closed = true;
      dialog.close();
      dialog.remove();
      resolve(chosen);
    };
    const go = async (path: string) => {
      const move = ++moves;
      const next = await browse(list, path, hidden);
      if (closed || move !== moves) return;
      shown = next;
      draw();
    };
    const button = (label: string, act: () => void, className = "") => {
      const made = document.createElement("button");
      made.type = "button";
      made.textContent = label;
      made.className = className;
      made.addEventListener("click", act);
      return made;
    };
    const drawPlaces = () => {
      if (closed) return;
      const offered = places(sources.sessions, repositories, typed);
      const work = places([], folders, typed);
      const section = (title: string, paths: string[], more = 0) => {
        if (paths.length === 0) return [];
        const items = document.createElement("ul");
        for (const path of paths) {
          const entry = item(button(path, () => done(path), "entry"));
          if (title === "Work folders")
            entry.append(button("Browse", () => void go(path), "entry browse"));
          items.append(entry);
        }
        if (more > 0) items.append(item(`…and ${more} more; type to narrow them`));
        const heading = document.createElement("h3");
        heading.textContent = title;
        return [heading, items];
      };
      placesList.replaceChildren(
        ...section("Recent", offered.recent),
        ...section("Repositories", offered.repositories, offered.more),
        ...section("Work folders", work.repositories, work.more),
      );
    };
    const draw = () => {
      if (!shown) return;
      const at = shown;
      const heading = document.createElement("p");
      heading.className = "path";
      heading.textContent = at.path || "No folder";
      const problem = document.createElement("p");
      problem.className = "problem";
      problem.textContent = at.problem ?? "";
      const items = document.createElement("ul");
      if (at.parent !== null) {
        const parent = at.parent;
        items.append(item(button("↑ ..", () => void go(parent), "entry")));
      }
      for (const name of at.folders) {
        const into = at.path.endsWith("/") ? `${at.path}${name}` : `${at.path}/${name}`;
        items.append(item(button(`${name}/`, () => void go(into), "entry")));
      }
      if (at.truncated) items.append(item("…and more; write the folder to reach it"));
      const toggle = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = hidden;
      box.addEventListener("change", () => {
        hidden = box.checked;
        void go(at.path);
      });
      toggle.append(box, " Hidden folders");
      const choose = button("Choose this folder", () => done(at.path), "primary");
      choose.disabled = at.path === "";
      const actions = document.createElement("div");
      actions.className = "actions";
      actions.append(
        toggle,
        button("Cancel", () => done(null)),
        choose,
      );
      walker.replaceChildren(heading, problem, items, actions);
    };

    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      done(null);
    });
    document.body.append(dialog);
    dialog.showModal();
    drawPlaces();
    void go(from);
    void sources
      .repositories()
      .then((paths) => {
        if (closed) return;
        repositories = paths;
        drawPlaces();
      })
      .catch((error) => {
        if (!closed) sourceProblem.textContent = String(error);
      });
    void sources
      .folders?.()
      .then((offered) => {
        if (closed) return;
        folders = offered.paths;
        sourceLimit.textContent = offered.truncated
          ? "Some work folders are omitted. Browse a root or write its path in Starts in."
          : "";
        drawPlaces();
      })
      .catch((error) => {
        if (!closed) sourceProblem.textContent = String(error);
      });
  });
}

function item(content: Node | string): HTMLLIElement {
  const made = document.createElement("li");
  made.append(content);
  return made;
}
