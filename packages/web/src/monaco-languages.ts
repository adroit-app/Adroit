// What Monaco completes and checks each language with, loaded only for the
// languages the user added.

import type { EditorLanguage } from "./editor-languages.ts";

type MakeWorker = new () => Worker;

const workers = new Map<string, MakeWorker>();

export function languageWorker(label: string): MakeWorker | undefined {
  return workers.get(label);
}

const LOADS: Readonly<Record<EditorLanguage, () => Promise<void>>> = {
  async css() {
    const [{ default: made }] = await Promise.all([
      import("monaco-editor/language/css/css.worker.js?worker"),
      import("monaco-editor/languages/features/css/register"),
    ]);
    for (const label of ["css", "scss", "less"]) workers.set(label, made);
  },
  async html() {
    const [{ default: made }] = await Promise.all([
      import("monaco-editor/language/html/html.worker.js?worker"),
      import("monaco-editor/languages/features/html/register"),
    ]);
    for (const label of ["html", "handlebars", "razor"]) workers.set(label, made);
  },
  async json() {
    const [{ default: made }] = await Promise.all([
      import("monaco-editor/language/json/json.worker.js?worker"),
      import("monaco-editor/languages/features/json/register"),
    ]);
    workers.set("json", made);
  },
  async typescript() {
    const [{ default: made }, { javascriptDefaults, typescriptDefaults }] = await Promise.all([
      import("monaco-editor/language/typescript/ts.worker.js?worker"),
      import("monaco-editor/languages/features/typescript/register"),
    ]);
    for (const label of ["typescript", "javascript"]) workers.set(label, made);
    // Only the open file is known here, so every import of another would be
    // told as an error.
    for (const defaults of [typescriptDefaults, javascriptDefaults])
      defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
  },
};

export async function loadLanguages(languages: readonly EditorLanguage[]): Promise<void> {
  await Promise.all(languages.map((one) => LOADS[one]()));
}
