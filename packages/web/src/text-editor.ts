// Adroit's own editor, which needs no program on the machine: one text area
// for a file, saved when asked to.

import { element } from "./dom.ts";
import type { EditedFile } from "./edited-file.ts";
import { keptLanguages } from "./editor-languages.ts";
import { icon } from "./icons.ts";
import { keysIn } from "./keys.ts";
import { shownKey } from "./shell.ts";

/** What asks the editor the focus is in to save, as its key does. */
export const SAVE_EVENT = "adroit-save";

export interface TextEditor {
  element: HTMLElement;
  focus(): void;
  close(): void;
}

/** Where the text itself is written. */
export interface TextArea {
  element: HTMLElement;
  /** Puts `text` in place of what is written. */
  write(text: string): void;
  /** Colours it as the file `path` is. */
  named?(path: string): void;
  focus(): void;
  close(): void;
}

/** A plain text area, for a device Monaco is not made for, and until it is loaded. */
function plainArea(text: string, changed: (text: string) => void): TextArea {
  const area = element("textarea", {
    className: "text-editor-text plain",
    ariaLabel: "Text",
    spellcheck: false,
    value: text,
  });
  area.addEventListener("input", () => changed(area.value));
  return {
    element: area,
    write(next) {
      area.value = next;
    },
    focus: () => area.focus(),
    close() {},
  };
}

async function loadMonaco() {
  const [{ monacoArea }, { loadLanguages }] = await Promise.all([
    import("./monaco.ts"),
    import("./monaco-languages.ts"),
  ]);
  await loadLanguages(keptLanguages(localStorage)).catch((error: unknown) =>
    console.warn("The languages added are only coloured", error),
  );
  return monacoArea;
}

export function textEditor(file: EditedFile, changed: () => void = () => {}): TextEditor {
  const within = (path: string) =>
    path.startsWith(`${file.folder}/`) ? path.slice(file.folder.length + 1) : path;
  const name = element("input", {
    type: "text",
    className: "text-editor-name mono",
    ariaLabel: "File name",
    placeholder: "Name the file, such as notes/plan.md",
    spellcheck: false,
    autocomplete: "off",
  });
  const standing = element("span", { className: "text-editor-standing", role: "status" });
  const button = (label: string, run: () => void) => {
    const made = element("button", { type: "button", className: "button" }, label);
    made.addEventListener("click", run);
    return made;
  };
  const save = button("Save", () => void saving());
  const keys = keysIn("editor.save", "editor");
  if (keys) save.title = `Save (${shownKey(keys)})`;
  // What this area holds; another view of the file may have been typed in since.
  let written = file.text;
  const typed = (text: string) => {
    written = text;
    file.type(text);
  };
  let area = plainArea(file.text, typed);
  const clash = element(
    "div",
    { className: "text-editor-clash", role: "alert" },
    element("span", {}, "The file was changed on the disk since you opened it."),
    button("Take the disk's", () => void file.reload()),
    button("Keep mine", () => void saving(true)),
  );
  const draw = () => {
    const { path, standing: at, unsaved } = file;
    if (path !== undefined) name.value = within(path);
    name.readOnly = path !== undefined;
    name.title = path ?? file.folder;
    standing.textContent =
      at.at === "failed"
        ? at.reason
        : { saved: "", modified: "Unsaved", saving: "Saving…", changed: "Unsaved" }[at.at];
    standing.classList.toggle("failed", at.at === "failed");
    save.disabled = at.at === "saving" || (path !== undefined && !unsaved);
    clash.hidden = at.at !== "changed";
    changed();
  };
  const follow = file.watch(() => {
    if (file.text !== written) {
      written = file.text;
      area.write(file.text);
    }
    draw();
  });
  const saving = async (overwrite = false) => {
    await file.save(name.value, overwrite);
    if (file.path === undefined) name.focus();
    else area.named?.(file.path);
  };
  const made = element(
    "section",
    { className: "text-editor" },
    element("header", {}, icon("file-text", 14), name, standing, save),
    clash,
    area.element,
  );
  made.addEventListener(SAVE_EVENT, () => void saving());
  name.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) void saving().then(() => area.focus());
  });
  draw();
  let closed = false;
  if (!matchMedia("(pointer: coarse)").matches)
    loadMonaco().then(
      (monacoArea) => {
        if (closed) return;
        const focused = area.element.contains(document.activeElement);
        const rich = monacoArea(file.text, file.path ?? "", typed);
        area.element.replaceWith(rich.element);
        area = rich;
        if (focused) area.focus();
      },
      (error: unknown) => console.warn("The plain text area is kept", error),
    );
  return {
    element: made,
    focus: () => (file.path === undefined ? name.focus() : area.focus()),
    close() {
      closed = true;
      follow();
      area.close();
    },
  };
}
