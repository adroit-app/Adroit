// The folder chooser the start form opens: a dialog that walks the
// machine's folders and answers with the one chosen.

import { browse, type ListFolder, type ShownFolder } from "./folders.ts";

/** Asks the user for a folder on the machine, starting from `from`; null when they cancel. */
export function chooseFolder(list: ListFolder, from: string): Promise<string | null> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "folders";
    let hidden = false;
    let shown: ShownFolder | undefined;
    // Only the latest move draws: one overtaken by a quicker click is dropped.
    let moves = 0;

    const done = (chosen: string | null) => {
      dialog.close();
      dialog.remove();
      resolve(chosen);
    };
    const go = async (path: string) => {
      const move = ++moves;
      const next = await browse(list, path, hidden);
      if (move !== moves) return;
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
      dialog.replaceChildren(heading, problem, items, actions);
    };

    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      done(null);
    });
    document.body.append(dialog);
    dialog.showModal();
    void go(from);
  });
}

function item(content: Node | string): HTMLLIElement {
  const made = document.createElement("li");
  made.append(content);
  return made;
}
