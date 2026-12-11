// Settings' keys: every binding listed action by action, or area by area as
// keys.toml writes them, each changed, taken away or put back in place, and
// the file kept at once.

import "./keys-editor.css";
import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import { keepKeys, keptKeys } from "./kept-keys.ts";
import { type KeyField, keyField } from "./key-field.ts";
import { type Action, does, isAction, type KeyFile, keyFile } from "./keys.ts";
import {
  type ActionKeys,
  addFor,
  type Bound,
  clashes,
  clashesFor,
  EMPTY,
  everywhere,
  keyProblem,
  listedIn,
  normalKeys,
  PLACES,
  type Place,
  placeHint,
  placeTitle,
  rebind,
  removedIn,
  removeFor,
  replaceFor,
  resetAction,
  resetIn,
  sections,
  typesText,
  unbind,
} from "./keys-model.ts";
import { writtenKeys } from "./keys-text.ts";
import { shownKey } from "./shell.ts";

type View = "action" | "area";

const VIEWS: readonly [View, string, string][] = [
  [
    "action",
    "By action",
    "Each action with the keys that run it, in every area it works in. Click a key to change it, × to take it away, + to add one. A key marked with an area runs the action only there.",
  ],
  [
    "area",
    "By area",
    "Every binding, area by area, as keys.toml writes them. An area's binding wins there over a Global one; click one to change it.",
  ],
];

type Open =
  | { view: "action"; action: Action; old?: Bound }
  | { view: "area"; place: Place; keys?: string };

/** Where the editor reads and keeps keys.toml: this browser's, unless told otherwise. */
export interface KeyStore {
  read(): string;
  /** Keeps the text, and puts it in force unless it has a mistake. */
  keep(text: string): string | undefined;
}

const KEPT: KeyStore = { read: keptKeys, keep: keepKeys };

export function keysEditor(store: KeyStore = KEPT): HTMLElement {
  let view: View = "action";
  let filter = "";
  let text = store.read();
  let failed: string | undefined;
  let confirming = false;
  let writing = false;
  let open: Open | undefined;

  const tabs = VIEWS.map(([which, title]) => {
    const tab = element("button", { type: "button", role: "tab" }, title);
    tab.dataset.focus = `view:${which}`;
    tab.addEventListener("click", () => {
      view = which;
      open = undefined;
      draw();
    });
    return [which, tab] as const;
  });
  const search = element("input", {
    type: "search",
    className: "keys-bar-search",
    placeholder: "Filter by key, action or what it does",
    ariaLabel: "Filter the keys",
    spellcheck: false,
    autocomplete: "off",
  });
  search.addEventListener("input", () => {
    filter = search.value.trim().toLowerCase();
    open = undefined;
    draw();
  });
  const raw = element("button", { type: "button", className: "button" }, "Edit keys.toml");
  raw.dataset.focus = "raw";
  raw.addEventListener("click", () => {
    writing = !writing;
    draw();
  });
  const resetAll = element("button", { type: "button", className: "button" }, "Reset all…");
  resetAll.addEventListener("click", () => {
    confirming = true;
    draw();
    root.querySelector<HTMLElement>('[data-focus="confirm"]')?.focus();
  });
  const bar = element(
    "div",
    { className: "keys-bar" },
    element("div", { className: "segmented", role: "tablist" }, ...tabs.map(([, tab]) => tab)),
    search,
    raw,
    resetAll,
  );
  const body = element("div", { className: "keys-body" });
  const root = element("div", { className: "keys-editor" }, bar, body);

  const keep = (next: string) => {
    try {
      store.keep(next);
      text = next;
      failed = undefined;
    } catch (error) {
      failed = `keys.toml cannot be kept: ${error instanceof Error ? error.message : String(error)}`;
    }
  };
  const apply = (next: KeyFile, focus?: string) => {
    keep(writtenKeys(text, next));
    close(focus);
  };

  function draw(): void {
    const active = document.activeElement;
    const focused = active instanceof HTMLElement ? active.dataset.focus : undefined;
    for (const [which, tab] of tabs) {
      tab.className = which === view ? "on" : "";
      tab.ariaSelected = String(which === view);
    }
    resetAll.disabled = confirming;
    raw.ariaExpanded = String(writing);
    const read = keyFile(text);
    const parts: HTMLElement[] = [];
    if (confirming) parts.push(confirm());
    if (writing || typeof read === "string") parts.push(rawFile());
    parts.push(
      element("p", { className: "keys-lead" }, VIEWS.find(([which]) => which === view)?.[2] ?? ""),
    );
    if (failed !== undefined) parts.push(element("p", { className: "keys-error" }, failed));
    if (typeof read === "string")
      parts.push(
        element(
          "p",
          { className: "keys-error" },
          `keys.toml cannot be read, so it cannot be changed here until it is fixed: ${read}`,
        ),
      );
    else parts.push(...(view === "action" ? byAction(read) : byArea(read)));
    body.replaceChildren(...parts);
    if (focused !== undefined && document.activeElement === document.body)
      root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus();
  }

  function confirm(): HTMLElement {
    const yes = element(
      "button",
      { type: "button", className: "button danger" },
      "Reset every binding",
    );
    yes.dataset.focus = "confirm";
    yes.addEventListener("click", () => {
      confirming = false;
      keep(writtenKeys(text, EMPTY));
      open = undefined;
      draw();
    });
    const no = element("button", { type: "button", className: "button" }, "Keep them");
    no.addEventListener("click", () => {
      confirming = false;
      draw();
      resetAll.focus();
    });
    const box = element(
      "div",
      { className: "keys-confirm", role: "alertdialog", ariaLabel: "Reset every binding?" },
      element("p", { className: "keys-confirm-head" }, "Reset every binding?"),
      element(
        "p",
        { className: "binding-note" },
        "keys.toml is left with no binding of its own, so every key does what Adroit binds it to. Its comments stay.",
      ),
      element("div", { className: "binding-actions" }, yes, no),
    );
    box.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      no.click();
    });
    return box;
  }

  function rawFile(): HTMLElement {
    const file = element("textarea", {
      className: "settings-keys-file",
      name: "keys-file",
      spellcheck: false,
      rows: 10,
      placeholder: '[tree]\n"Ctrl+n" = "cursor.down"\nj = "none"',
    });
    file.value = text;
    const wrong = element("output", { className: "settings-keys-wrong" });
    const read = keyFile(text);
    if (typeof read === "string") wrong.textContent = read;
    const save = element("button", { type: "button", className: "button" }, "Keep");
    save.addEventListener("click", () => {
      keep(file.value);
      draw();
      root.querySelector<HTMLElement>(".settings-keys-file")?.focus();
    });
    return element(
      "fieldset",
      { className: "keys-file" },
      element("legend", { className: "settings-legend" }, "keys.toml"),
      element(
        "p",
        { className: "binding-note" },
        "Each table is an area, as By area names it, binding keys to an action by its name there; none takes them away. A file with a mistake is kept, and the bindings stay as they were.",
      ),
      file,
      element("div", { className: "settings-keys-keep" }, save, wrong),
    );
  }

  function byAction(file: KeyFile): HTMLElement[] {
    return sections(file).flatMap((section) => {
      const shown = section.actions.filter(
        (item) =>
          finds(filter, [item.does, item.action]) ||
          item.keys.some((bound) => finds(filter, [bound.keys, shownKeys(bound.keys)])),
      );
      if (shown.length === 0) return [];
      return [
        element(
          "section",
          { className: "keys-group" },
          element("h2", {}, section.title),
          ...shown.map((item) => actionRow(file, item)),
        ),
      ];
    });
  }

  function actionRow(file: KeyFile, item: ActionKeys): HTMLElement {
    const editing = open?.view === "action" && open.action === item.action ? open : undefined;
    const label = element("div", { className: "action-row-label" }, item.does);
    if (item.changed) {
      const reset = link("Reset", () => apply(resetAction(file, item.action)));
      reset.title = "Back to Adroit's keys for it";
      reset.dataset.focus = `reset:${item.action}`;
      label.append(element("span", { className: "binding-mark" }, "changed"), reset);
    }
    const keys = element("div", { className: "action-keys" });
    for (const bound of item.keys) {
      const partial = !everywhere(item, bound);
      const where = bound.places.map(placeTitle).join(" · ");
      const change = element(
        "button",
        {
          type: "button",
          className: "chip-key",
          title: partial ? `Change; only in ${where}` : "Change",
        },
        keysShown(bound.keys),
      );
      change.dataset.focus = `chip:${item.action}:${bound.keys}`;
      if (partial) change.append(element("span", { className: "chip-where" }, where));
      change.addEventListener("click", () => {
        open = { view: "action", action: item.action, old: bound };
        draw();
      });
      const remove = element(
        "button",
        {
          type: "button",
          className: "chip-remove",
          title: "Take it away",
          ariaLabel: `Take ${bound.keys} away`,
        },
        icon("x", 12),
      );
      remove.addEventListener("click", () =>
        apply(removeFor(file, item.action, bound.keys, bound.places), `add:${item.action}`),
      );
      keys.append(
        element("span", { className: `key-chip${partial ? " partial" : ""}` }, change, remove),
      );
    }
    if (item.keys.length === 0)
      keys.append(element("span", { className: "action-none" }, "No keys"));
    if (editing === undefined) {
      const add = element(
        "button",
        { type: "button", className: "chip-add", title: "Add keys", ariaLabel: "Add keys" },
        icon("plus", 12),
      );
      add.dataset.focus = `add:${item.action}`;
      add.addEventListener("click", () => {
        open = { view: "action", action: item.action };
        draw();
      });
      keys.append(add);
    }
    const hint = element("div", { className: "settings-hint" }, element("code", {}, item.action));
    const row = element(
      "div",
      { className: `action-row${editing ? " open" : ""}` },
      element(
        "div",
        { className: "action-row-main" },
        element("div", { className: "action-row-text" }, label, hint),
        keys,
      ),
    );
    if (editing) row.append(actionForm(file, item, editing.old));
    return row;
  }

  function close(focus?: string): void {
    open = undefined;
    draw();
    if (focus) root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focus)}"]`)?.focus();
  }

  function actionForm(file: KeyFile, item: ActionKeys, old: Bound | undefined): HTMLElement {
    const back = old ? `chip:${item.action}:${old.keys}` : `add:${item.action}`;
    let chosen: Place[] = old
      ? [...old.places]
      : item.places.includes("global")
        ? ["global"]
        : [...item.places];
    const notes = element("div", { className: "binding-notes" });
    const save = element(
      "button",
      { type: "button", className: "button primary" },
      old ? "Save" : "Add",
    );
    const cancel = element("button", { type: "button", className: "button" }, "Cancel");
    const next = (): KeyFile | undefined => {
      const keys = normalKeys(field.value());
      const places = PLACES.filter((place) => chosen.includes(place));
      if (keys === "" || places.length === 0 || keyProblem(keys) !== undefined) return undefined;
      return old
        ? replaceFor(file, item.action, old, { keys, places })
        : addFor(file, item.action, keys, places);
    };
    const same = () => {
      const keys = normalKeys(field.value());
      const places = PLACES.filter((place) => chosen.includes(place));
      return old !== undefined && old.keys === keys && old.places.join() === places.join();
    };
    const update = () => {
      const keys = normalKeys(field.value());
      const places = PLACES.filter((place) => chosen.includes(place));
      const problem = keys === "" ? undefined : keyProblem(keys);
      const said: HTMLElement[] = [];
      if (keys !== "" && places.length === 0)
        said.push(note("bad", "Choose an area for the keys to run it in."));
      if (problem !== undefined) said.push(note("bad", `${keys} cannot be bound: ${problem}`));
      const valid = next() !== undefined;
      if (valid) {
        for (const clash of clashesFor(file, item.action, keys, places, old))
          said.push(note("warn", clash));
        if (places.includes("global") && typesText(keys))
          said.push(
            note(
              "warn",
              `Bound in Global, ${keys} is taken from the tree and the terminals, where it moves and types. Bind it in the areas it is for instead, or hold Ctrl or Command with it.`,
            ),
          );
      }
      notes.replaceChildren(...said);
      save.disabled = !valid || same() || field.recording();
    };
    const commit = () => {
      const made = next();
      if (made !== undefined && !same() && !field.recording())
        apply(made, `chip:${item.action}:${normalKeys(field.value())}`);
    };
    const field = keyField(old?.keys ?? "", old === undefined, update, commit);
    save.addEventListener("click", commit);
    cancel.addEventListener("click", () => close(back));
    const form = element("div", { className: "binding-form" }, field.element);
    if (item.places.length > 1) {
      form.append(
        element(
          "div",
          { className: "binding-areas" },
          element("span", { className: "binding-areas-label" }, "Runs it in"),
          ...item.places.map((place) => {
            const box = element("input", { type: "checkbox" });
            box.checked = chosen.includes(place);
            box.addEventListener("change", () => {
              chosen = chosen.filter((one) => one !== place);
              if (box.checked) chosen.push(place);
              update();
            });
            return element(
              "label",
              { className: "binding-area", title: placeHint(place) },
              box,
              placeTitle(place),
            );
          }),
        ),
      );
    }
    form.append(notes, element("div", { className: "binding-actions" }, save, cancel));
    closesOnEscape(form, field, () => close(back));
    update();
    queueMicrotask(() => field.focus());
    return form;
  }

  function byArea(file: KeyFile): HTMLElement[] {
    return PLACES.flatMap((place) => {
      const shows = (keys: string, action: Action) =>
        finds(filter, [keys, shownKeys(keys), action, does(action)]);
      const rows = listedIn(file, place).filter((one) => shows(one.keys, one.action));
      const gone = removedIn(file, place).filter((one) => shows(one.keys, one.action));
      const adding = open?.view === "area" && open.place === place && open.keys === undefined;
      if (filter !== "" && rows.length === 0 && gone.length === 0 && !adding) return [];
      const group = element(
        "section",
        { className: "keys-group keys-area" },
        element(
          "div",
          { className: "keys-area-head" },
          element("h2", {}, placeTitle(place)),
          element("div", { className: "settings-hint" }, placeHint(place)),
        ),
      );
      for (const one of rows) {
        if (open?.view === "area" && open.place === place && open.keys === one.keys) {
          group.append(bindingForm(file, place, one.keys, one.action));
          continue;
        }
        const row = element(
          "div",
          { className: "binding", title: "Click to change", tabIndex: 0, role: "button" },
          element("span", { className: "binding-keys" }, keysShown(one.keys)),
          element(
            "span",
            { className: "binding-action" },
            does(one.action),
            element("code", { className: "binding-name" }, one.action),
          ),
        );
        row.dataset.focus = `binding:${place}:${one.keys}`;
        const edit = () => {
          open = { view: "area", place, keys: one.keys };
          draw();
        };
        row.addEventListener("click", edit);
        row.addEventListener("keydown", (event) => {
          if (event.target !== row || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          event.stopPropagation();
          edit();
        });
        if (one.was !== one.action) {
          const reset = link(one.was === undefined ? "Remove" : "Reset", () =>
            apply(resetIn(file, place, one.keys)),
          );
          reset.title = one.was === undefined ? "Take it away" : `Back to ${one.was}`;
          row.append(
            element(
              "span",
              { className: "binding-mark" },
              one.was === undefined ? "added" : "changed",
            ),
            reset,
          );
        }
        group.append(row);
      }
      for (const one of gone) {
        const restore = link("Restore", () => apply(resetIn(file, place, one.keys)));
        restore.dataset.focus = `restore:${place}:${one.keys}`;
        group.append(
          element(
            "div",
            { className: "binding gone" },
            element("span", { className: "binding-keys" }, keysShown(one.keys)),
            element(
              "span",
              { className: "binding-action" },
              does(one.action),
              element("code", { className: "binding-name" }, one.action),
            ),
            element("span", { className: "binding-mark" }, "taken away"),
            restore,
          ),
        );
      }
      if (adding) group.append(bindingForm(file, place, undefined, undefined));
      else {
        const add = link("+ Add binding", () => {
          open = { view: "area", place };
          draw();
        });
        add.dataset.focus = `add-binding:${place}`;
        group.append(element("div", { className: "binding-add" }, add));
      }
      return [group];
    });
  }

  function bindingForm(
    file: KeyFile,
    place: Place,
    was: string | undefined,
    wasAction: Action | undefined,
  ): HTMLElement {
    const back = was === undefined ? `add-binding:${place}` : `binding:${place}:${was}`;
    const select = element("select", {
      className: "settings-select binding-action-select",
      ariaLabel: "Action",
    });
    for (const section of sections(EMPTY)) {
      const group = element("optgroup", { label: section.title });
      for (const item of section.actions)
        group.append(element("option", { value: item.action }, `${item.does} — ${item.action}`));
      select.append(group);
    }
    select.value = wasAction ?? listedIn(EMPTY, place)[0]?.action ?? "cursor.down";
    const notes = element("div", { className: "binding-notes" });
    const save = element(
      "button",
      { type: "button", className: "button primary" },
      was === undefined ? "Add" : "Save",
    );
    const cancel = element("button", { type: "button", className: "button" }, "Cancel");
    const action = (): Action | undefined => (isAction(select.value) ? select.value : undefined);
    const valid = () => {
      const keys = normalKeys(field.value());
      return keys !== "" && keyProblem(keys) === undefined;
    };
    const same = () => normalKeys(field.value()) === was && action() === wasAction;
    const update = () => {
      const keys = normalKeys(field.value());
      const problem = keys === "" ? undefined : keyProblem(keys);
      notes.replaceChildren(
        ...(problem === undefined ? [] : [note("bad", `${problem}.`)]),
        ...(valid() ? clashes(file, place, keys, was).map((clash) => note("warn", clash)) : []),
      );
      save.disabled = !valid() || same() || field.recording();
    };
    const commit = () => {
      const chosen = action();
      if (chosen === undefined || !valid() || same() || field.recording()) return;
      const keys = normalKeys(field.value());
      apply(rebind(file, place, was, keys, chosen), `binding:${place}:${keys}`);
    };
    const field = keyField(was ?? "", was === undefined, update, commit);
    select.addEventListener("change", update);
    save.addEventListener("click", commit);
    cancel.addEventListener("click", () => close(back));
    const actions = element(
      "div",
      { className: "binding-actions" },
      save,
      cancel,
      element("div", { className: "binding-actions-spacer" }),
    );
    if (was !== undefined) {
      const remove = element("button", { type: "button", className: "button danger" }, "Delete");
      remove.addEventListener("click", () =>
        apply(unbind(file, place, was), `add-binding:${place}`),
      );
      actions.append(remove);
    }
    const form = element(
      "div",
      { className: "binding-form" },
      field.element,
      select,
      notes,
      actions,
    );
    closesOnEscape(form, field, () => close(back));
    update();
    queueMicrotask(() => field.focus());
    return form;
  }

  draw();
  return root;
}

function closesOnEscape(form: HTMLElement, field: KeyField, close: () => void): void {
  form.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || field.recording()) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
}

function link(text: string, click: () => void): HTMLButtonElement {
  const button = element("button", { type: "button", className: "keys-link" }, text);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    click();
  });
  return button;
}

function note(kind: "warn" | "bad", text: string): HTMLElement {
  return element("div", { className: `binding-note ${kind}` }, text);
}

function shownKeys(keys: string): string {
  return keys.split(" ").map(shownKey).join(" ");
}

function keysShown(keys: string): HTMLElement {
  return element(
    "span",
    { className: "keys-kbd" },
    ...keys.split(" ").map((key) => element("kbd", {}, shownKey(key))),
  );
}

function finds(filter: string, haystacks: readonly string[]): boolean {
  return filter === "" || haystacks.some((one) => one.toLowerCase().includes(filter));
}
