// The parts every settings page is made of, as Adroit's Settings window draws
// them: groups of rows, each row what the setting is called and says on the
// left, its control on the right.

import { element } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";

/** Settings that belong together, under `title` when they have one. */
export function settingGroup(title: string | undefined, ...rows: HTMLElement[]): HTMLElement {
  return element(
    "section",
    { className: "settings-section" },
    ...(title === undefined ? [] : [element("h2", { className: "settings-section-title" }, title)]),
    element("div", { className: "settings-group" }, ...rows),
  );
}

export interface Row {
  label: string;
  hint?: string;
  /** What became of the last change, under the hint. */
  said?: HTMLElement;
}

/** One setting: its name and hint on the left, `controls` on the right. */
export function settingRow(row: Row, ...controls: HTMLElement[]): HTMLElement {
  const [first] = controls;
  if (first && !first.ariaLabel && !(first instanceof HTMLButtonElement))
    first.ariaLabel = row.label;
  const field =
    first instanceof HTMLInputElement ||
    first instanceof HTMLSelectElement ||
    first instanceof HTMLTextAreaElement
      ? first
      : undefined;
  if (field) field.id ||= `setting-${crypto.randomUUID()}`;
  return element(
    "div",
    { className: "settings-row" },
    element(
      "div",
      { className: "settings-row-label" },
      field
        ? element("label", { className: "settings-row-name", htmlFor: field.id }, row.label)
        : element("div", { className: "settings-row-name" }, row.label),
      ...(row.hint ? [element("div", { className: "settings-hint" }, row.hint)] : []),
      ...(row.said ? [row.said] : []),
    ),
    element("div", { className: "settings-row-control" }, ...controls),
  );
}

/** Where a row says what became of a change: being kept, or why it was not. */
export function said(): HTMLElement {
  return element("div", { className: "settings-said", role: "status" });
}

export function toggle(checked: boolean, changed: (on: boolean) => void): HTMLInputElement {
  const input = element("input", { type: "checkbox", className: "switch", role: "switch" });
  input.checked = checked;
  input.addEventListener("change", () => changed(input.checked));
  return input;
}

export function choice(
  choices: readonly (readonly [value: string, label: string])[],
  value: string,
  changed: (value: string) => void,
): HTMLSelectElement {
  const select = element(
    "select",
    { className: "settings-select" },
    ...choices.map(([one, label]) => element("option", { value: one }, label)),
  );
  select.value = value;
  select.addEventListener("change", () => changed(select.value));
  return select;
}

export interface FieldParts {
  value: string;
  placeholder?: string;
  /** Paths and commands, set in the terminal's face. */
  mono?: boolean;
  /** Told what the field holds once it is left. */
  changed(value: string): void;
}

export function textField(parts: FieldParts): HTMLInputElement {
  const input = element("input", {
    type: "text",
    className: `settings-text${parts.mono ? " settings-mono" : ""}`,
    placeholder: parts.placeholder ?? "",
    spellcheck: false,
    autocomplete: "off",
    autocapitalize: "off",
  });
  input.value = parts.value;
  input.addEventListener("change", () => parts.changed(input.value));
  return input;
}

export function textArea(parts: FieldParts): HTMLTextAreaElement {
  const area = element("textarea", {
    className: `settings-text-area${parts.mono ? " settings-mono" : ""}`,
    placeholder: parts.placeholder ?? "",
    spellcheck: false,
    rows: 3,
  });
  area.value = parts.value;
  area.addEventListener("change", () => parts.changed(area.value));
  return area;
}

export function numberField(
  parts: FieldParts & { min: number; max: number; step?: number },
): HTMLInputElement {
  const input = element("input", {
    type: "number",
    className: "settings-number",
    min: String(parts.min),
    max: String(parts.max),
    step: String(parts.step ?? 1),
  });
  input.value = parts.value;
  input.addEventListener("change", () => parts.changed(input.value));
  return input;
}

export function action(name: IconName, label: string, run: () => void): HTMLButtonElement {
  const button = element("button", { type: "button", className: "button" }, icon(name, 14), label);
  button.addEventListener("click", run);
  return button;
}

/** A line of the page that says something rather than set it. */
export function settingsNote(text: string): HTMLElement {
  return element("p", { className: "settings-page-note" }, text);
}
