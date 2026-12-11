// The settings on a page of their own, as Adroit's Settings window lays them
// out: what belongs to this browser, and what belongs to the machine, each
// page listed beside the one shown.

import { element } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import { keepKeys, keptKeys } from "./kept-keys.ts";
import { keyList } from "./key-list.ts";
import { keyFile } from "./keys.ts";
import { oldAdroitSection, type ReadOldAdroit } from "./old-adroit-dom.ts";
import { forgetPanel, keepPanel, keptPanel } from "./panel.ts";
import { panelEditor } from "./panel-editor.ts";
import type { AskProfiles } from "./profiles.ts";
import { profilesView } from "./profiles-view.ts";
import type { SettingsReply } from "./settings.ts";
import { type AskSettings, extensionFields } from "./settings-fields.ts";
import type { Shell } from "./shell.ts";
import type { Terminal } from "./terminals.ts";
import {
  keepFont,
  keepNamedTheme,
  keepTheme,
  keptFont,
  keptTheme,
  keptThemes,
  type ThemeChoice,
  terminalFont,
} from "./theme.ts";
import { THEMES, type ThemeKind } from "./themes.ts";

export type SettingsPlace = "appearance" | "keys" | "profiles" | `extension:${string}`;

/** The page of the settings an address names; the appearance when it names none. */
export function settingsPlace(hash: string): SettingsPlace | undefined {
  if (hash === "#/settings") return "appearance";
  const page = /^#\/settings\/(.+)$/.exec(hash)?.[1];
  if (page === "appearance" || page === "keys" || page === "profiles") return page;
  const extension = page === undefined ? undefined : /^extension\/(.+)$/.exec(page)?.[1];
  return extension === undefined ? undefined : `extension:${decodeURIComponent(extension)}`;
}

function href(place: SettingsPlace): string {
  return place.startsWith("extension:")
    ? `#/settings/extension/${encodeURIComponent(place.slice("extension:".length))}`
    : `#/settings/${place}`;
}

export interface SettingsParts {
  machine: string;
  ask: AskSettings;
  profileAsk?: AskProfiles;
  profileKey?: string;
  openTerminal?: (terminal: Terminal) => void;
  /** The old Adroit's window files on this machine, where they can be read. */
  oldAdroit?: ReadOldAdroit;
  /** A settings place as a place on the machine they are of. */
  at?: (hash: string) => string;
}

const refreshers = new WeakMap<Shell, () => void>();

/** Refresh machine navigation while a profile form keeps its unsaved values. */
export function refreshSettings(frame: Shell): void {
  refreshers.get(frame)?.();
}

export function settingsScreen(frame: Shell, place: SettingsPlace, parts: SettingsParts): void {
  const item = (to: SettingsPlace, name: IconName, label: string) => {
    const link = element(
      "a",
      {
        className: `settings-nav-item${to === place ? " on" : ""}`,
        href: parts.at?.(href(to)) ?? href(to),
      },
      icon(name, 14),
      element("span", { className: "settings-nav-label" }, label),
    );
    if (to === place) link.ariaCurrent = "page";
    return link;
  };
  const machineItems = element("div", { className: "settings-nav-group" }, note("Reading…"));
  const nav = element(
    "nav",
    { className: "settings-nav", ariaLabel: "Settings" },
    element("p", { className: "settings-nav-heading" }, "This browser"),
    item("appearance", "palette", "Appearance"),
    item("keys", "keyboard", "Keys"),
    element("p", { className: "settings-nav-heading" }, `This machine: ${parts.machine}`),
    item("profiles", "code", "Profiles"),
    machineItems,
  );
  const pane = element("main", { className: "settings-pane" });
  frame.center.replaceChildren(element("div", { className: "settings-page" }, nav, pane));
  frame.describes(false);
  frame.crumbs([
    { icon: "device-desktop", text: parts.machine },
    { icon: "settings", text: "Settings" },
  ]);

  let navigationEpoch = 0;
  const read = () => {
    const epoch = ++navigationEpoch;
    const listed = Promise.resolve()
      .then(() => parts.ask({ op: "list" }))
      .catch(
        (error: unknown): SettingsReply => ({
          op: "refused",
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    void listed.then((reply) => {
      if (epoch !== navigationEpoch || frame.center.querySelector(".settings-nav") !== nav) return;
      if (reply.op !== "listed") {
        machineItems.replaceChildren(
          note(reply.op === "refused" ? reply.reason : "The settings cannot be read"),
        );
        return;
      }
      machineItems.replaceChildren(
        ...(reply.extensions.length === 0
          ? [note("No extension running here has settings")]
          : reply.extensions.map((one) => item(`extension:${one.id}`, "puzzle", one.id))),
      );
    });
    return listed;
  };
  refreshers.set(frame, () => {
    void read();
  });
  const listed = read();

  const drawAppearance = (told?: string[]): void => {
    const { oldAdroit } = parts;
    const old = oldAdroit === undefined ? [] : [oldAdroitSection(oldAdroit, drawAppearance, told)];
    pane.replaceChildren(head("Appearance"), appearance(...old));
  };
  if (place === "appearance") drawAppearance();
  else if (place === "keys") pane.replaceChildren(head("Keys"), ...keysEditor());
  else if (place === "profiles")
    pane.replaceChildren(
      head("Profiles"),
      profilesView({
        machine: parts.machine,
        key: parts.profileKey,
        ask:
          parts.profileAsk ??
          (async () => ({
            op: "refused",
            reason: "This machine has no profile settings connection",
          })),
        openTerminal: parts.openTerminal,
      }),
    );
  else {
    const id = place.slice("extension:".length);
    const body = element("div", { className: "settings-fields" }, note("Reading the settings…"));
    pane.replaceChildren(head(id), body);
    void listed.then((reply) => {
      if (reply.op !== "listed") {
        body.replaceChildren(
          note(reply.op === "refused" ? reply.reason : "The settings cannot be read"),
        );
        return;
      }
      const configured = reply.extensions.find((one) => one.id === id);
      body.replaceChildren(
        ...(configured === undefined
          ? [note("No extension running here has settings by that name")]
          : extensionFields(configured, parts.ask)),
      );
    });
  }
}

// The kept keys.toml, written here, and the bindings it leaves in force.
function keysEditor(): HTMLElement[] {
  const file = element("textarea", {
    className: "settings-keys-file",
    name: "keys-file",
    spellcheck: false,
    rows: 10,
    placeholder: '[tree]\n"Ctrl+n" = "cursor.down"\nj = "none"',
  });
  file.value = keptKeys();
  const wrong = element("output", { className: "settings-keys-wrong" });
  const kept = keyFile(file.value);
  if (typeof kept === "string") wrong.textContent = kept;
  let list = keyList();
  const keep = element("button", { type: "button", className: "button" }, "Keep");
  keep.addEventListener("click", () => {
    const mistake = keepKeys(file.value);
    wrong.textContent = mistake ?? "";
    if (mistake !== undefined) return;
    const next = keyList();
    list.replaceWith(next);
    list = next;
  });
  return [
    element(
      "fieldset",
      { className: "settings-fields" },
      element("legend", { className: "settings-legend" }, "keys.toml"),
      note(
        "Each table is an area, as the list below names it, binding keys to an action by its name there; none takes them away. A file with a mistake is kept, and the bindings stay as they were.",
      ),
      file,
      element("div", { className: "settings-keys-keep" }, keep, wrong),
    ),
    list,
  ];
}

function head(title: string): HTMLElement {
  return element("header", { className: "settings-pane-head" }, element("h1", {}, title));
}

function note(text: string): HTMLElement {
  return element("p", { className: "settings-note" }, text);
}

function appearance(...more: HTMLElement[]): HTMLElement {
  return element(
    "div",
    { className: "settings-sections" },
    ...more,
    themeChoices(),
    namedThemeChoices(),
    fontChoices(),
    panelEditor({ read: keptPanel, keep: keepPanel, forget: forgetPanel }),
  );
}

function fontChoices(): HTMLElement {
  const kept = keptFont();
  const family = element("input", {
    type: "text",
    className: "settings-select",
    name: "terminal-font",
    placeholder: "Adroit's own",
    spellcheck: false,
    autocomplete: "off",
  });
  family.value = kept.family ?? "";
  const size = element("input", {
    type: "number",
    className: "settings-select",
    name: "terminal-font-size",
    min: "10",
    max: "24",
    step: "1",
  });
  size.value = String(kept.size);
  const keep = () => {
    const font = terminalFont(JSON.stringify({ family: family.value, size: Number(size.value) }));
    keepFont(font);
    family.value = font.family ?? "";
    size.value = String(font.size);
  };
  family.addEventListener("change", keep);
  size.addEventListener("change", keep);
  return element(
    "fieldset",
    { className: "settings-fields" },
    element("legend", { className: "settings-legend" }, "Font of the terminals"),
    element("label", { className: "settings-choice settings-named-theme" }, "Family", family),
    element("label", { className: "settings-choice settings-named-theme" }, "Size", size),
    note(
      "Installed families are named as the system knows them; terminals opened from now on take it.",
    ),
  );
}

function namedThemeChoices(): HTMLElement {
  const kept = keptThemes();
  const choice = (kind: ThemeKind, label: string) => {
    const select = element("select", { className: "settings-select", name: `theme-${kind}` });
    for (const theme of THEMES.filter((one) => one.kind === kind)) {
      const option = element("option", { value: theme.name }, theme.name);
      option.selected = theme.name === kept[kind];
      select.append(option);
    }
    select.addEventListener("change", () => keepNamedTheme(kind, select.value));
    return element("label", { className: "settings-choice settings-named-theme" }, label, select);
  };
  return element(
    "fieldset",
    { className: "settings-fields" },
    element("legend", { className: "settings-legend" }, "Named themes"),
    choice("light", "Light"),
    choice("dark", "Dark"),
  );
}

function themeChoices(): HTMLElement {
  const kept = keptTheme();
  const choices: [ThemeChoice, string][] = [
    ["system", "As the system is set"],
    ["light", "Light"],
    ["dark", "Dark"],
  ];
  return element(
    "fieldset",
    { className: "settings-fields" },
    element("legend", { className: "settings-legend" }, "Theme of this browser"),
    ...choices.map(([choice, label]) => {
      const radio = element("input", { type: "radio", name: "theme", value: choice });
      radio.checked = choice === kept;
      radio.addEventListener("change", () => keepTheme(choice));
      return element("label", { className: "settings-choice" }, radio, label);
    }),
  );
}
