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

/** Asks the machine about its extensions' settings. */
export type AskSettings = (request: SettingsRequest) => Promise<SettingsReply>;

/** The fields of `configured`'s settings. */
export function extensionFields(configured: Configured, ask: AskSettings): HTMLElement[] {
  return configured.settings.map((setting) => row(configured.id, setting, ask));
}

function row(extension: string, setting: SettingShown, ask: AskSettings): HTMLElement {
  const said = element("span", { className: "settings-said", role: "status" });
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
      said.textContent = read.problem;
      show(kept);
      return;
    }
    field.disabled = true;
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
      said.textContent = "Kept";
    } else {
      said.textContent = reply.op === "refused" ? reply.reason : "It was not kept";
      show(kept);
    }
  });
  show(kept);
  return element(
    "label",
    { className: "settings-row" },
    element("span", { className: "settings-title" }, setting.title),
    field,
    said,
  );
}

function input(setting: SettingShown): HTMLInputElement | HTMLSelectElement {
  switch (setting.type) {
    case "boolean":
      return element("input", { type: "checkbox" });
    case "number":
      return element("input", { type: "number", step: "any" });
    case "string":
      return element("input", { type: "text", spellcheck: false });
    case "choice":
      return element(
        "select",
        {},
        ...setting.of.map((choice) => element("option", { value: choice }, choice)),
      );
  }
}
