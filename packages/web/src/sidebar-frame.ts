// What holds every environment's part of the tree: one bar over them all,
// with the filter and a menu of what is done to all of them, their rows in
// one list, and the sessions waiting on the user kept in sight below.

import { closesAny, closings } from "./close-all.ts";
import { type Choice, showContextMenu } from "./context-menu.ts";
import type { DeviceStorage } from "./device.ts";
import { element } from "./dom.ts";
import { keepHidden, keptHidden } from "./hidden-parts.ts";
import { type IconName, icon } from "./icons.ts";
import { keysIn, keysOf } from "./keys.ts";
import type { Sidebar } from "./sidebar.ts";
import { type Closable, PARTS, type Part } from "./tree-rows.ts";
import { keepView, keptView, type TreeView } from "./tree-view.ts";

const PART_ICONS: Readonly<Record<Part, IconName>> = {
  files: "files",
  sessions: "message",
  terminals: "terminal",
  editors: "code",
  worktrees: "git-branch",
};

/** The parts the list shows too, whose toggles stay while it is shown. */
const LISTED: readonly Part[] = ["sessions", "terminals", "editors"];

/** What the menu over every environment does. */
export interface EveryEnvironment {
  /** Finds a session or a folder to work in. */
  find?(): void;
  addEnvironment?(): void;
  addMachine?(): void;
  /** Shows the machines listed, and what is listed of each. */
  machines?(): void;
  /** Closes, after asking, what `closes` names in each environment. */
  closeAll?(closes: ReadonlyMap<Sidebar, Closable>): void;
  /** Deletes, after asking, the closed sessions named of each environment. */
  deleteArchived?(archived: ReadonlyMap<Sidebar, readonly string[]>): void;
  /** Where the parts hidden and the view chosen are kept; without it they last as long as the page. */
  storage?: DeviceStorage;
}

export interface SidebarFrame {
  element: HTMLElement;
  /** Lists `environments`, and no others, in their order. */
  list(environments: readonly Sidebar[]): void;
}

export function sidebarFrame(does: EveryEnvironment): SidebarFrame {
  let listed: readonly Sidebar[] = [];
  const input = element("input", {
    type: "search",
    className: "filter-field-input",
    placeholder: "Filter",
    spellcheck: false,
  });
  const field = element(
    "label",
    { className: "filter-field", title: "Narrow the list by name; Esc clears it" },
    element("span", { className: "filter-field-funnel" }, icon("filter", 13)),
    input,
  );
  const { storage } = does;
  const hidden = storage ? keptHidden(storage) : new Set<Part>();
  const toggles = PARTS.map((part) => {
    const toggle = element(
      "button",
      { type: "button", className: "icon-button part-toggle" },
      icon(PART_ICONS[part], 14),
    );
    const tell = () => {
      const shown = !hidden.has(part);
      toggle.ariaPressed = String(shown);
      toggle.title = toggle.ariaLabel = `${shown ? "Hide" : "Show"} ${part}`;
    };
    toggle.addEventListener("click", () => {
      if (!hidden.delete(part)) hidden.add(part);
      if (storage) keepHidden(storage, hidden);
      tell();
      for (const one of listed) one.hide(hidden);
    });
    tell();
    return { part, toggle };
  });
  const parts = element(
    "span",
    { className: "part-toggles" },
    ...toggles.map(({ toggle }) => toggle),
  );
  let view: TreeView = storage ? keptView(storage) : "tree";
  const views = element(
    "button",
    { type: "button", className: "icon-button view-toggle" },
    icon("list", 14),
  );
  const tellView = () => {
    const listing = view === "list";
    views.ariaPressed = String(listing);
    views.title = views.ariaLabel = listing ? "Show as a tree" : "Show as a list";
    for (const { part, toggle } of toggles) toggle.hidden = listing && !LISTED.includes(part);
  };
  views.addEventListener("click", () => {
    view = view === "list" ? "tree" : "list";
    if (storage) keepView(storage, view);
    tellView();
    for (const one of listed) one.view(view);
  });
  tellView();
  const more = element(
    "button",
    {
      type: "button",
      className: "icon-button list-row-start",
      title: "More for every environment",
      ariaLabel: "More for every environment",
      ariaHasPopup: "menu",
    },
    icon("dots", 14),
  );
  const trees = element("div", { className: "sidebar-trees" });
  const waiting = element("div", { className: "sidebar-waitings" });
  const narrow = () => {
    for (const one of listed) one.filter(input.value);
  };
  input.addEventListener("input", narrow);
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    input.value = "";
    narrow();
  });
  const choices = (): Choice[] => {
    const closable = new Map(listed.map((one) => [one, one.closable()]));
    const { find, addEnvironment, addMachine, machines, closeAll, deleteArchived } = does;
    const archived = new Map(
      listed.map((one) => [one, one.archived()] as const).filter(([, ids]) => ids.length > 0),
    );
    const found = keysOf("picker.open");
    const viewed = keysIn("tree.view", "tree");
    const fold = (open: boolean) => {
      for (const one of listed) one.fold(open);
    };
    return [
      ...(find
        ? [
            {
              label: "Go to anything…",
              icon: "search" as const,
              run: find,
              ...(found === undefined ? {} : { keys: found }),
            },
          ]
        : []),
      ...(addEnvironment
        ? [{ label: "Add environment…", icon: "plus" as const, run: addEnvironment }]
        : []),
      ...(addMachine ? [{ label: "Add machine…", icon: "plus" as const, run: addMachine }] : []),
      ...(machines ? [{ label: "Machines…", icon: "device-desktop" as const, run: machines }] : []),
      ...(closeAll
        ? closings(every([...closable.values()])).map(({ label, icon, closes }, at) => ({
            label,
            icon,
            apart: at === 0,
            disabled: !closesAny(closes),
            // What is closed in each environment is what the same way closes there.
            run: () =>
              closeAll(
                new Map(
                  [...closable].flatMap(([one, held]) => {
                    const closes = closings(held)[at]?.closes;
                    return closes && closesAny(closes) ? [[one, closes] as const] : [];
                  }),
                ),
              ),
          }))
        : []),
      ...(deleteArchived
        ? [
            {
              label: "Delete archived sessions…",
              icon: "trash" as const,
              disabled: archived.size === 0,
              run: () => deleteArchived(archived),
            },
          ]
        : []),
      {
        label: view === "list" ? "Show as a tree" : "Show as a list",
        icon: "list" as const,
        apart: true,
        run: () => views.click(),
        ...(viewed === undefined ? {} : { keys: viewed }),
      },
      { label: "Fold all", icon: "chevron-right", apart: true, run: () => fold(false) },
      { label: "Unfold all", icon: "chevron-down", run: () => fold(true) },
    ];
  };
  more.addEventListener("click", () => {
    const at = more.getBoundingClientRect();
    showContextMenu(at.right, at.bottom + 2, choices());
  });
  return {
    element: element(
      "div",
      { className: "sidebar-machines" },
      element(
        "div",
        { className: "sidebar-bar" },
        field,
        element("span", { className: "sidebar-tools" }, views, parts),
        more,
      ),
      trees,
      waiting,
    ),
    list(environments) {
      const joined = environments.filter((one) => !listed.includes(one));
      listed = environments;
      // Moving an element takes the focus from what is in it.
      const place = (into: HTMLElement, parts: readonly HTMLElement[]) => {
        if (
          parts.length === into.children.length &&
          parts.every((one, at) => one === into.children[at])
        )
          return;
        into.replaceChildren(...parts);
      };
      place(
        trees,
        environments.map((one) => one.element),
      );
      place(
        waiting,
        environments.map((one) => one.waiting),
      );
      for (const one of joined) {
        one.filter(input.value);
        one.hide(hidden);
        one.view(view);
      }
    },
  };
}

/** All that `held` names together. */
export function every(held: readonly Closable[]): Closable {
  return {
    sessions: held.flatMap((one) => one.sessions),
    terminals: held.flatMap((one) => one.terminals),
    editors: held.flatMap((one) => one.editors),
  };
}
