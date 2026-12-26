// The text area of Adroit's own editor, drawn by Monaco. Loaded only once a
// file is opened in it, as it is larger than the rest of the page.

import "monaco-editor/features/register.all";
import "monaco-editor/basic-languages/monaco.contribution";
import * as monaco from "monaco-editor/editor";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import { languageWorker } from "./monaco-languages.ts";
import type { TextArea } from "./text-editor.ts";
import { keptFont, themeKind } from "./theme.ts";

self.MonacoEnvironment = {
  getWorker: (_, label) => new (languageWorker(label) ?? EditorWorker)(),
};

// One file may be open in several places, and Monaco keeps one model to a name.
let opened = 0;

/** The colour the page's stylesheet gives `name`, as Monaco reads one. */
function colour(name: string): string {
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  document.body.append(probe);
  const [red = 0, green = 0, blue = 0] =
    getComputedStyle(probe)
      .color.match(/[\d.]+/g)
      ?.map(Number) ?? [];
  probe.remove();
  return `#${[red, green, blue].map((one) => Math.round(one).toString(16).padStart(2, "0")).join("")}`;
}

function drawTheme(): void {
  const dark = document.documentElement.dataset.theme ?? themeKind();
  monaco.editor.defineTheme("adroit", {
    base: dark === "dark" ? "vs-dark" : "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": colour("--ground"),
      "editor.foreground": colour("--text"),
      "editorLineNumber.foreground": colour("--text-3"),
      "scrollbar.shadow": "#00000000",
      // As faint as the page's own scrollbars, in the same colour.
      "scrollbarSlider.background": `${colour("--text")}4d`,
      "scrollbarSlider.hoverBackground": `${colour("--text")}4d`,
      "scrollbarSlider.activeBackground": `${colour("--text")}4d`,
    },
  });
  monaco.editor.setTheme("adroit");
}

export function monacoArea(text: string, path: string, changed: (text: string) => void): TextArea {
  drawTheme();
  const element = document.createElement("div");
  element.className = "text-editor-text";
  const language = (of: string) => {
    const name = of.slice(of.lastIndexOf("/") + 1);
    return monaco.languages
      .getLanguages()
      .find(
        (one) => one.filenames?.includes(name) || one.extensions?.some((end) => name.endsWith(end)),
      )?.id;
  };
  const model = monaco.editor.createModel(
    text,
    language(path),
    monaco.Uri.from({ scheme: "adroit", authority: String(opened++), path: path || "/" }),
  );
  const editor = monaco.editor.create(element, {
    model,
    automaticLayout: true,
    fontFamily: "var(--mono)",
    fontSize: keptFont().size,
    minimap: { enabled: false },
    scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8, useShadows: false },
    scrollBeyondLastLine: false,
    wordWrap: "on",
    padding: { top: 12, bottom: 12 },
    // Words of the file itself offered while typing get in the way of prose.
    wordBasedSuggestions: "off",
  });
  // Monaco shows its scrollbar to a pointer anywhere over the text; the page's
  // own come only with a scroll.
  let shown: ReturnType<typeof setTimeout> | undefined;
  editor.onDidScrollChange((moved) => {
    if (!moved.scrollTopChanged && !moved.scrollLeftChanged) return;
    element.classList.add("scrolling");
    clearTimeout(shown);
    shown = setTimeout(() => element.classList.remove("scrolling"), 800);
  });
  model.onDidChangeContent(() => changed(model.getValue()));
  return {
    element,
    write: (next) => model.setValue(next),
    named: (next) => monaco.editor.setModelLanguage(model, language(next) ?? "plaintext"),
    focus: () => editor.focus(),
    close() {
      clearTimeout(shown);
      editor.dispose();
      model.dispose();
    },
  };
}
