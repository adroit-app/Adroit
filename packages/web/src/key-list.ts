// The keys help drawn over the window: every binding, area by area, in
// columns, the area the focus is in first.

import { element } from "./dom.ts";
import { type HelpGroup, type HelpRow, helpGroups, helpTopics } from "./key-help.ts";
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
  const head = [
    element(
      "div",
      { className: "keys-help-head" },
      element("span", { className: "keys-help-title" }, shown.title),
      ...(shown.here ? [element("span", { className: "keys-help-here" }, "Here")] : []),
    ),
    element("div", { className: "keys-help-hint" }, shown.hint),
  ];
  return element(
    "section",
    { className: `keys-help-group${shown.here ? " here" : ""}` },
    ...helpTopics(shown).flatMap((topic, at) => {
      const [first, ...rest] = topic.rows.map(row);
      return [
        // One box, as WebKit does not keep a heading with what follows it by `break-after`.
        element(
          "div",
          { className: "keys-help-start" },
          ...(at === 0 ? head : []),
          ...(topic.title === undefined
            ? []
            : [element("div", { className: "keys-help-topic" }, topic.title)]),
          ...(first === undefined ? [] : [first]),
        ),
        ...rest,
      ];
    }),
  );
}

function row(shown: HelpRow): HTMLElement {
  return element(
    "div",
    {
      className: `keys-help-row${shown.changed ? " changed" : ""}`,
      title: shown.changed ? `${shown.action}, bound by keys.toml` : shown.action,
    },
    element("span", { className: "keys-help-label" }, shown.does),
    element(
      "span",
      { className: "keys-help-keys" },
      ...shown.keys.map(sequence),
      ...(shown.through === undefined ? [] : ["–", sequence(shown.through)]),
    ),
  );
}

function sequence(keys: string): HTMLElement {
  return element(
    "span",
    { className: "keys-help-seq" },
    ...keys.split(" ").map((key) => element("kbd", {}, shownKey(key))),
  );
}
