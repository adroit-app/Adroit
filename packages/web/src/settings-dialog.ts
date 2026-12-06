// The extensions' settings, drawn by the page from what each declares: a
// dialog that lists them and keeps each change as soon as it is made.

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

/** Shows the machine's extensions' settings until the user closes them. */
export function editSettings(ask: AskSettings): void {
  const dialog = element("dialog", { className: "settings", ariaLabel: "Extension settings" });
  const body = element("div", { className: "settings-body" }, "Reading the settings…");
  const close = element("button", { type: "button", className: "settings-close" }, "Close");
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove());
  dialog.append(element("h2", {}, "Extension settings"), body, close);
  document.body.append(dialog);
  dialog.showModal();
  void ask({ op: "list" })
    .catch(
      (error: unknown): SettingsReply => ({
        op: "refused",
        reason: error instanceof Error ? error.message : String(error),
      }),
    )
    .then((reply) => {
      if (reply.op !== "listed") {
        body.textContent = reply.op === "refused" ? reply.reason : "The settings cannot be read";
        return;
      }
      if (reply.extensions.length === 0) {
        body.textContent = "No extension running here has settings";
        return;
      }
      body.replaceChildren(...reply.extensions.map((one) => extension(one, ask)));
    });
}

function extension(configured: Configured, ask: AskSettings): HTMLElement {
  return element(
    "fieldset",
    { className: "settings-extension" },
    element("legend", {}, configured.id),
    ...configured.settings.map((setting) => row(configured.id, setting, ask)),
  );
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
