// The settings on a page of their own, as Adroit's Settings window lays them
// out: what belongs to this browser, and what belongs to the machine, each
// page listed beside the one shown.

import { element } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import { boundKeys } from "./keys.ts";
import type { SettingsReply } from "./settings.ts";
import { type AskSettings, extensionFields } from "./settings-fields.ts";
import { type Shell, shownKey } from "./shell.ts";
import { keepTheme, keptTheme, type ThemeChoice } from "./theme.ts";
import { profilesView } from "./profiles-view.ts";
import type { AskProfiles } from "./profiles.ts";
import type { Terminal } from "./terminals.ts";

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
      { className: `settings-nav-item${to === place ? " on" : ""}`, href: href(to) },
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

  if (place === "appearance") pane.replaceChildren(head("Appearance"), appearance());
  else if (place === "keys") pane.replaceChildren(head("Keys"), keys());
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

function head(title: string): HTMLElement {
  return element("header", { className: "settings-pane-head" }, element("h1", {}, title));
}

function note(text: string): HTMLElement {
  return element("p", { className: "settings-note" }, text);
}

function appearance(): HTMLElement {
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

const WHERE: Readonly<Record<string, string>> = {
  global: "Everywhere",
  tree: "The tree",
  content: "The content",
  details: "The details",
  prompt: "Writing",
};

function keys(): HTMLElement {
  return element(
    "table",
    { className: "settings-keys" },
    element(
      "thead",
      {},
      element(
        "tr",
        {},
        element("th", {}, "Keys"),
        element("th", {}, "Does"),
        element("th", {}, "Where"),
      ),
    ),
    element(
      "tbody",
      {},
      ...boundKeys().map((bound) =>
        element(
          "tr",
          {},
          element(
            "td",
            { className: "settings-keys-keys" },
            ...bound.keys.split(" ").map((key) => element("kbd", {}, shownKey(key))),
          ),
          element("td", {}, bound.does),
          element("td", { className: "settings-keys-where" }, WHERE[bound.area] ?? bound.area),
        ),
      ),
    ),
  );
}
