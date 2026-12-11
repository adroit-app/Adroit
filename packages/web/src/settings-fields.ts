// An extension's settings, drawn by the page from what it declares, each
// change kept as soon as it is made.

import { element } from "./dom.ts";
import {
  type Configured,
  type SettingShown,
  type SettingsReply,
  type SettingsRequest,
  settingValue,
} from "./settings.ts";
import { said as saidLine, settingGroup, settingRow } from "./settings-form.ts";

/** Asks the machine about its extensions' settings. */
export type AskSettings = (request: SettingsRequest) => Promise<SettingsReply>;

/** The fields of `configured`'s settings, a row each. */
export function extensionFields(configured: Configured, ask: AskSettings): HTMLElement[] {
  return [
    settingGroup(
      undefined,
      ...configured.settings.map((setting) => row(configured.id, setting, ask)),
    ),
  ];
}

function row(extension: string, setting: SettingShown, ask: AskSettings): HTMLElement {
  const said = saidLine();
  const field = input(setting);
  // What the machine keeps, put back when a change is refused.
  let kept = setting.value;
  const typed = () =>
    field instanceof HTMLInputElement && field.type === "checkbox" ? field.checked : field.value;
  const show = (value: unknown) => {
    if (field instanceof HTMLInputElement && field.type === "checkbox")
      field.checked = value === true;
    else field.value = String(value ?? "");
  };
  field.addEventListener("change", async () => {
    const read = settingValue(setting, typed());
    if ("problem" in read) {
      said.classList.add("wrong");
      said.textContent = read.problem;
      show(kept);
      return;
    }
    field.disabled = true;
    said.classList.remove("wrong");
    said.textContent = "Keeping…";
    const reply = await ask({ op: "set", extension, key: setting.key, value: read.value }).catch(
      (error: unknown): SettingsReply => ({
        op: "refused",
        reason: error instanceof Error ? error.message : String(error),
      }),
    );
    field.disabled = false;
    if (reply.op === "set") {
      kept = read.value;
      said.textContent = "";
    } else {
      said.classList.add("wrong");
      said.textContent = reply.op === "refused" ? reply.reason : "It was not kept";
      show(kept);
    }
  });
  show(kept);
  return settingRow({ label: setting.title, said }, field);
}

function input(setting: SettingShown): HTMLInputElement | HTMLSelectElement {
  switch (setting.type) {
    case "boolean":
      return element("input", { type: "checkbox", className: "switch", role: "switch" });
    case "number":
      return element("input", { type: "number", step: "any", className: "settings-number" });
    case "string":
      return element("input", { type: "text", spellcheck: false, className: "settings-text" });
    case "choice":
      return element(
        "select",
        { className: "settings-select" },
        ...setting.of.map((choice) => element("option", { value: choice }, choice)),
      );
  }
}
