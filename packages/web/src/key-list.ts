// The current key bindings, shared by Settings and the in-place key list.

import { element } from "./dom.ts";
import { type Area, boundKeys } from "./keys.ts";
import { shownKey } from "./shell.ts";
import { showView } from "./view-dialog.ts";

const WHERE: Readonly<Record<string, string>> = {
  global: "Everywhere",
  tree: "The tree",
  content: "The content",
  details: "The details",
  files: "Files",
  prompt: "Writing",
  terminal: "A terminal",
};

export function showKeyList(area: Area): void {
  const dialog = showView("Keys", keyList(area));
  dialog.addEventListener("keydown", (event) => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
      return;
    if (event.key === "q" || event.key === "F1") {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) dialog.close();
    }
  });
}

export function keyList(area?: Area): HTMLElement {
  const bindings = boundKeys();
  if (area !== undefined) {
    const rank = (of: string) => (of === area ? 0 : of === "global" ? 1 : 2);
    bindings.sort((a, b) => rank(a.area) - rank(b.area));
  }
  return element(
    "table",
    { className: "settings-keys" },
    element(
      "thead",
      {},
      element(
        "tr",
        {},
        element("th", {}, "Keys"),
        element("th", {}, "Does"),
        element("th", {}, "Where"),
      ),
    ),
    element(
      "tbody",
      {},
      ...bindings.map((bound) =>
        element(
          "tr",
          bound.changed ? { className: "settings-keys-changed", title: "Bound by keys.toml" } : {},
          element(
            "td",
            {},
            element(
              "span",
              { className: "settings-keys-keys" },
              ...bound.keys.split(" ").map((key) => element("kbd", {}, shownKey(key))),
            ),
          ),
          element(
            "td",
            {},
            bound.does,
            element("code", { className: "settings-keys-action" }, bound.action),
          ),
          element(
            "td",
            { className: "settings-keys-where" },
            WHERE[bound.area] ?? bound.area,
            element("code", { className: "settings-keys-action" }, `[${bound.area}]`),
          ),
        ),
      ),
    ),
  );
}
