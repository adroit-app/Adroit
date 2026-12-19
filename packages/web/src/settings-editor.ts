// The editor's settings: which one files open in, and, where that is Monaco,
// the languages it completes and checks.

import type { DeviceStorage } from "./device.ts";
import { element } from "./dom.ts";
import { EDITOR_LANGUAGES, keepLanguages, keptLanguages, LANGUAGES } from "./editor-languages.ts";
import { chosenEditor, type Editor, keepEditor, keptEditor, OWN } from "./editors.ts";
import { action, settingGroup, settingRow } from "./settings-form.ts";

/**
 * The editor files open in: Adroit's own, or one of those `editors` finds on
 * the app's computer. `chosen` is told whether it is Adroit's own.
 */
function defaultEditor(
  storage: DeviceStorage,
  editors: (() => Promise<readonly Editor[]>) | undefined,
  chosen: (own: boolean) => void,
): HTMLElement {
  const choice = element("select", { className: "settings-select", ariaLabel: "Editor" });
  const offer = (found: readonly Editor[]) => {
    const kept = keptEditor(storage);
    const offered = [OWN, ...found];
    choice.replaceChildren(
      ...offered.map(({ id, name }) => element("option", { value: id }, name)),
    );
    choice.value = chosenEditor(offered, kept).id;
    chosen(choice.value === OWN.id);
  };
  choice.addEventListener("change", () => {
    keepEditor(storage, choice.value);
    chosen(choice.value === OWN.id);
  });
  offer([]);
  // Until the editors are listed, the one kept is taken to be there.
  if (editors) chosen(keptEditor(storage) === OWN.id);
  void editors?.().then(offer, (error: unknown) => {
    console.debug("The editors could not be listed", error);
    offer([]);
  });
  return settingGroup(
    "Files",
    settingRow(
      {
        label: "Open in",
        hint: editors
          ? "Monaco, which comes with Adroit, or an editor found on this computer. Files of other machines open in it too, and go back as you save."
          : "The desktop app can open files in the editors of its computer too.",
      },
      choice,
    ),
  );
}

export function editorPage(
  storage: DeviceStorage,
  editors?: () => Promise<readonly Editor[]>,
): HTMLElement {
  const body = element("div", { className: "settings-general" });
  const languages = element("div", { className: "settings-general" });
  const files = defaultEditor(storage, editors, (own) => {
    languages.hidden = !own;
  });
  body.append(files, languages);
  const draw = () => {
    const added = keptLanguages(storage);
    const left = EDITOR_LANGUAGES.filter((one) => !added.includes(one));
    const add = element(
      "select",
      { className: "settings-select", ariaLabel: "Add a language" },
      element("option", { value: "" }, "Add a language…"),
      ...left.map((one) => element("option", { value: one }, LANGUAGES[one])),
    );
    add.addEventListener("change", () => {
      const chosen = left.find((one) => one === add.value);
      if (chosen === undefined) return;
      keepLanguages(storage, [...added, chosen]);
      draw();
    });
    languages.replaceChildren(
      settingGroup(
        "Languages",
        ...(added.length === 0
          ? [
              settingRow({
                label: "None added",
                hint: "Every file is still coloured by its language.",
              }),
            ]
          : added.map((one) =>
              settingRow(
                { label: LANGUAGES[one] },
                action("x", "Remove", () => {
                  keepLanguages(
                    storage,
                    added.filter((other) => other !== one),
                  );
                  draw();
                }),
              ),
            )),
        ...(left.length === 0
          ? []
          : [
              settingRow(
                {
                  label: "Complete and check",
                  hint: "As you type. Monaco knows the open file alone, so it does not tell what is wrong with imports. Files opened from now on take the change.",
                },
                add,
              ),
            ]),
      ),
    );
  };
  draw();
  return body;
}
