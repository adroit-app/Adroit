// The sessions' tree, in the sidebar: a filter and a button to start a
// session over the rows of each workspace, its worktrees and its sessions.

import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import type { Session } from "./sessions.ts";
import { glyph } from "./shell.ts";
import { type TreeRow, treeRows, when } from "./tree-rows.ts";

export interface Sidebar {
  element: HTMLElement;
  /** Draws `sessions`, the one `shown` marked as the one the content shows. */
  update(sessions: readonly Session[], shown: string | undefined): void;
}

/** Each depth of the tree steps in this far. */
const STEP = 14;

export function sidebar(now: () => number = Date.now, openSettings?: () => void): Sidebar {
  const input = element("input", {
    type: "search",
    className: "filter-field-input",
    placeholder: "Filter sessions",
    spellcheck: false,
  });
  const field = element(
    "label",
    { className: "filter-field" },
    element("span", { className: "filter-field-funnel" }, icon("search", 13)),
    input,
  );
  const start = element(
    "a",
    { className: "icon-button", href: "#/", title: "Start a session" },
    icon("plus", 16),
  );
  const bar = element("div", { className: "sidebar-bar" }, field, start);
  if (openSettings) {
    const gear = element(
      "button",
      { className: "icon-button", type: "button", title: "Extension settings" },
      icon("settings", 16),
    );
    gear.addEventListener("click", openSettings);
    bar.append(gear);
  }
  const rows = element("nav", { className: "list-rows", ariaLabel: "Sessions" });
  const panel = element("div", { className: "sidebar-content" }, bar, rows);
  let sessions: readonly Session[] = [];
  let shown: string | undefined;
  const draw = () => {
    const made = treeRows(sessions, input.value).map((row) =>
      drawRow(row, row.kind === "session" && row.id === shown, now()),
    );
    if (made.length === 0)
      made.push(
        element(
          "div",
          { className: "list-row dim vacant-note" },
          sessions.length === 0 ? "No sessions yet" : "No session matches",
        ),
      );
    rows.replaceChildren(...made);
  };
  input.addEventListener("input", draw);
  input.addEventListener("focus", () => field.classList.add("on"));
  input.addEventListener("blur", () => field.classList.remove("on"));
  return {
    element: panel,
    update(listed, current) {
      sessions = listed;
      shown = current;
      draw();
    },
  };
}

function drawRow(row: TreeRow, shown: boolean, now: number): HTMLElement {
  const indent = `${8 + row.depth * STEP}px`;
  if (row.kind === "session") {
    const link = element(
      "a",
      {
        className: `list-row session${shown ? " shown" : ""}`,
        href: `#/session/${encodeURIComponent(row.id)}`,
        title: row.id,
      },
      glyph(row.state),
      element("span", { className: "list-row-name" }, row.name),
      element("span", { className: "list-row-meta" }, when(row.started, now)),
    );
    link.style.paddingLeft = indent;
    if (shown) link.ariaCurrent = "page";
    return link;
  }
  const place = element(
    "div",
    { className: `list-row ${row.kind === "workspace" ? "head" : "dim"}`, title: row.path },
    element(
      "span",
      { className: "place-mark" },
      icon(row.kind === "workspace" ? "folder-open" : "git-branch", 14),
    ),
    element("span", { className: "list-row-name" }, row.name),
  );
  place.style.paddingLeft = indent;
  return place;
}
