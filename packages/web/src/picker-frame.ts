// The dialog the picker and the folder chooser share: a field over what it
// finds, whose keys never leave the field.

import { element } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import { keyGlyphs } from "./key-glyph.ts";
import { keyName } from "./keys.ts";
import { type Range, startOf } from "./match.ts";
import type { PickerRow } from "./picker.ts";

/** `text` with what matched in it marked. */
function marked(text: string, ranges: readonly Range[]): (string | HTMLElement)[] {
  const parts: (string | HTMLElement)[] = [];
  let at = 0;
  for (const [from, to] of ranges) {
    if (from > at) parts.push(text.slice(at, from));
    parts.push(element("mark", {}, text.slice(from, to)));
    at = to;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

/** What a key does in the field: closes the dialog, or moves the selection. */
export function pickerKey(event: KeyboardEvent): "close" | 1 | -1 | undefined {
  const key = keyName(event, /Mac|iPhone|iPad/.test(navigator.userAgent));
  if (event.key === "Escape" || key === "Mod+p") return "close";
  if (event.key === "ArrowDown" || key === "Ctrl+n") return 1;
  if (event.key === "ArrowUp" || key === "Ctrl+p") return -1;
  return undefined;
}

export function pickerFrame(name: string, asks: string, placeholder: string) {
  const dialog = element("dialog", { className: "command-picker", ariaLabel: name });
  const resultsId = `picker-${crypto.randomUUID()}`;
  const input = element("input", {
    className: "picker-input",
    type: "search",
    role: "combobox",
    ariaLabel: asks,
    placeholder,
    spellcheck: false,
    autocomplete: "off",
    ariaAutoComplete: "list",
    ariaExpanded: "true",
  });
  input.setAttribute("aria-controls", resultsId);
  const closeButton = element(
    "button",
    { type: "button", className: "icon-button", ariaLabel: "Close picker", title: "Escape" },
    icon("x", 16),
  );
  const list = element("div", {
    id: resultsId,
    className: "picker-results",
    role: "listbox",
    ariaLabel: "Matches",
  });
  const message = element("p", { className: "picker-message", role: "status" });
  dialog.append(
    element("header", { className: "picker-search" }, icon("search", 18), input, closeButton),
    list,
    message,
  );
  const highlight = (selected: number, scroll = false) => {
    const options = [...list.querySelectorAll<HTMLElement>('[role="option"]')];
    options.forEach((option, index) => {
      option.setAttribute("aria-selected", String(index === selected));
    });
    const active = options[selected];
    if (active) {
      input.setAttribute("aria-activedescendant", active.id);
      if (scroll) active.scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  };
  /** Draws `row`, found by `words`, as the `index`th match. */
  const option = (
    row: PickerRow,
    index: number,
    symbol: IconName,
    kind: string,
    words: readonly string[],
  ) => {
    const made = element(
      "button",
      {
        type: "button",
        role: "option",
        className: `picker-option${row.waiting ? " waiting" : ""}`,
        id: `${resultsId}-${index}`,
        tabIndex: -1,
      },
      icon(symbol, 16),
      element(
        "span",
        { className: "picker-copy" },
        element("span", { className: "picker-name" }, ...marked(row.title, row.matched.name)),
        element(
          "span",
          { className: "picker-detail" },
          ...row.facts.map((fact) =>
            element("span", { className: "picker-fact" }, ...marked(fact, startOf(words, fact))),
          ),
          ...(row.path === ""
            ? []
            : [
                element(
                  "span",
                  { className: "picker-fact" },
                  ...marked(row.path, row.matched.path),
                ),
              ]),
        ),
      ),
      ...("keys" in row && row.keys !== undefined
        ? [element("kbd", { className: "picker-keys" }, keyGlyphs(row.keys))]
        : []),
      element("span", { className: "picker-kind" }, kind),
    );
    made.querySelector(".icon")?.classList.add("picker-symbol");
    made.dataset.key = row.key;
    return made;
  };
  return { dialog, input, list, closeButton, message, highlight, option };
}
