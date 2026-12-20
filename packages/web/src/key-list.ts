// The keys help drawn over the window: every binding, area by area, in
// columns, the area the focus is in first.

import { element } from "./dom.ts";
import { type HelpGroup, helpGroups } from "./key-help.ts";
import { type Area, boundKeys, pressable } from "./keys.ts";
import { MAC, shownKey } from "./shell.ts";
import { showView } from "./view-dialog.ts";
import "./key-help.css";

export function showKeyList(area: Area): void {
  const dialog = showView("Keyboard Shortcuts", keyList(area));
  dialog.classList.add("keys-help-dialog");
  dialog.addEventListener("keydown", (event) => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
      return;
    if (event.key === "q" || event.key === "F1") {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) dialog.close();
      return;
    }
    const by = { j: 40, k: -40, d: 320, u: -320 }[event.key];
    const groups = dialog.querySelector(".view-body");
    if (by === undefined || !groups) return;
    event.preventDefault();
    groups.scrollBy({ top: by, behavior: "smooth" });
  });
}

export function keyList(area?: Area): HTMLElement {
  const bindings = boundKeys().filter((bound) => pressable(bound.keys, MAC));
  return element(
    "div",
    { className: "keys-help-columns" },
    ...helpGroups(bindings, area).map(group),
  );
}

function group(shown: HelpGroup): HTMLElement {
  return element(
    "section",
    { className: `keys-help-group${shown.here ? " here" : ""}` },
    element(
      "div",
      { className: "keys-help-head" },
      element("span", { className: "keys-help-title" }, shown.title),
      ...(shown.here ? [element("span", { className: "keys-help-here" }, "Here")] : []),
    ),
    element("div", { className: "keys-help-hint" }, shown.hint),
    ...shown.rows.map((row) =>
      element(
        "div",
        {
          className: `keys-help-row${row.changed ? " changed" : ""}`,
          title: row.changed ? `${row.action}, bound by keys.toml` : row.action,
        },
        element("span", { className: "keys-help-label" }, row.does),
        element(
          "span",
          { className: "keys-help-keys" },
          ...row.keys.map((keys) =>
            element(
              "span",
              { className: "keys-help-seq" },
              ...keys.split(" ").map((key) => element("kbd", {}, shownKey(key))),
            ),
          ),
        ),
      ),
    ),
  );
}
