// The settings on a page of their own, as Adroit's Settings window lays them
// out: the machine's pages under its name, the app's for every machine below
// them, About apart at the foot, and the page chosen beside them.

import { keptIn } from "./app-shell.ts";
import { detailsPanelPage } from "./details-panel-page.ts";
import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import { keysEditor } from "./keys-editor.ts";
import { forgetPanel, keepPanel, keptPanel } from "./panel.ts";
import type { AskProfiles } from "./profiles.ts";
import { profilesView } from "./profiles-view.ts";
import type { AskServer } from "./server.ts";
import type { Configured, SettingsReply } from "./settings.ts";
import { type AskSettings, extensionFields } from "./settings-fields.ts";
import { generalPage } from "./settings-general.ts";
import {
  keptWhere,
  type NavEntry,
  type SettingsPlace,
  settingsHref,
  settingsNav,
  settingsTitle,
} from "./settings-nav.ts";
import { aboutPage, consolePage, windowPage } from "./settings-pages.ts";
import type { Shell } from "./shell.ts";
import type { Terminal } from "./terminals.ts";
import { keepNamedTheme, keepTheme, keptTheme, keptThemes, type ThemeChoice } from "./theme.ts";
import { THEMES, type ThemeKind } from "./themes.ts";
import "./settings.css";

export { type SettingsPlace, settingsPlace } from "./settings-nav.ts";

export interface SettingsParts {
  machine: string;
  ask: AskSettings;
  profileAsk?: AskProfiles;
  profileKey?: string;
  openTerminal?: (terminal: Terminal) => void;
  /** Asks the machine's server about itself. */
  askServer?: AskServer;
  /** A settings place as a place on the machine they are of. */
  at?: (hash: string) => string;
}

/** What keeps this page's own settings: this browser, or the app. */
const HERE = keptIn(typeof location === "undefined" ? "https:" : location.protocol);

const refreshers = new WeakMap<Shell, () => void>();

/** Reads the machine's pages again, keeping what the page shown holds unsaved. */
export function refreshSettings(frame: Shell): void {
  refreshers.get(frame)?.();
}

export function settingsScreen(frame: Shell, place: SettingsPlace, parts: SettingsParts): void {
  let shown = place;
  const address = (to: SettingsPlace) => parts.at?.(settingsHref(to)) ?? settingsHref(to);
  const nav = element("nav", { className: "settings-nav", ariaLabel: "Settings" });
  const pane = element("main", { className: "settings-pane" });
  frame.center.replaceChildren(element("div", { className: "settings-page" }, nav, pane));
  frame.describes(false);
  frame.crumbs([
    { icon: "device-desktop", text: parts.machine },
    { icon: "settings", text: "Settings" },
  ]);

  let extensions: Configured[] = [];
  let profiles: { ids: string[]; default: string | null } | undefined;
  let unread: string | undefined;
  const item = (entry: NavEntry) => {
    const on = entry.place === shown;
    const link = element(
      "a",
      {
        className: `settings-nav-item${entry.sub ? " sub" : ""}${on ? " on" : ""}`,
        href: address(entry.place),
        title: entry.isDefault ? `${entry.label}, used for new sessions` : entry.label,
      },
      ...(entry.icon ? [icon(entry.icon, 16)] : []),
      element("span", { className: "settings-nav-label" }, entry.label),
      ...(entry.isDefault
        ? [
            element(
              "span",
              { className: "settings-nav-mark", ariaLabel: "Used for new sessions" },
              icon("check", 12),
            ),
          ]
        : []),
    );
    if (on) link.ariaCurrent = "page";
    return link;
  };
  const drawNav = () => {
    const model = settingsNav({
      machine: parts.machine,
      shown,
      profiles,
      extensions,
      details: true,
    });
    nav.replaceChildren(
      ...model.groups.flatMap((group, at) => [
        element("p", { className: "settings-nav-heading" }, group.heading),
        ...group.entries.map(item),
        ...(at === 0 && unread !== undefined
          ? [element("p", { className: "settings-nav-note" }, unread)]
          : []),
      ]),
      element("div", { className: "settings-nav-spacer" }),
      item(model.foot),
    );
  };

  let epoch = 0;
  const read = () => {
    const now = ++epoch;
    const current = () => now === epoch && frame.center.contains(nav);
    const listed = Promise.resolve()
      .then(() => parts.ask({ op: "list" }))
      .catch((error: unknown): SettingsReply => refused(error));
    void listed.then((reply) => {
      if (!current()) return;
      extensions = reply.op === "listed" ? reply.extensions : [];
      unread =
        reply.op === "listed"
          ? undefined
          : reply.op === "refused"
            ? reply.reason
            : "The extensions' settings cannot be read";
      drawNav();
    });
    const agents = shown === "agents" || shown.startsWith("agent:");
    if (agents && parts.profileAsk)
      void Promise.resolve()
        .then(() => parts.profileAsk?.({ op: "list" }))
        .then((reply) => {
          if (!current() || reply?.op !== "listed") return;
          profiles = {
            ids: reply.catalog.profiles.map((one) => one.id),
            default: reply.catalog.default_profile,
          };
          drawNav();
        })
        .catch((error: unknown) => console.debug("The profiles could not be listed", error));
    return listed;
  };
  refreshers.set(frame, () => void read());
  drawNav();
  const listed = read();

  const measure = element("div", { className: "settings-measure" });
  const title = element("h1", {}, settingsTitle(shown, extensions));
  pane.replaceChildren(element("header", { className: "settings-pane-head" }, title), measure);
  const kept = keptWhere(shown, parts.machine, HERE);
  const body = page(
    shown,
    parts,
    listed,
    (to) => {
      shown = to;
      title.textContent = settingsTitle(shown, extensions);
      history.replaceState(null, "", address(to));
      drawNav();
    },
    () => void read(),
  );
  measure.replaceChildren(
    ...(kept === undefined ? [] : [element("p", { className: "settings-kept" }, kept)]),
    ...body,
  );
  void listed.then(() => {
    if (frame.center.contains(title)) title.textContent = settingsTitle(shown, extensions);
  });
}

function page(
  place: SettingsPlace,
  parts: SettingsParts,
  listed: Promise<SettingsReply>,
  chose: (to: SettingsPlace) => void,
  changed: () => void,
): HTMLElement[] {
  if (place === "general") return [generalPage(parts.machine, parts.ask)];
  if (place === "agents" || place.startsWith("agent:"))
    return [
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
        ...(place.startsWith("agent:") ? { profile: place.slice("agent:".length) } : {}),
        chose: (id) => chose(`agent:${id}`),
        changed,
      }),
    ];
  if (place === "appearance") return [appearance()];
  if (place === "window") return windowPage(HERE === "app");
  if (place === "console") return consolePage();
  if (place === "details")
    return [detailsPanelPage({ read: keptPanel, keep: keepPanel, forget: forgetPanel })];
  if (place === "keys") return [keysEditor()];
  if (place === "about") return aboutPage(parts.machine, parts.askServer);
  const id = place.slice("extension:".length);
  const body = element("div", { className: "settings-extension" }, note("Reading the settings…"));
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
  return [body];
}

function refused(error: unknown): SettingsReply {
  return { op: "refused", reason: error instanceof Error ? error.message : String(error) };
}

function note(text: string): HTMLElement {
  return element("p", { className: "settings-note" }, text);
}

function appearance(): HTMLElement {
  return element("div", { className: "settings-sections" }, themeChoices(), namedThemeChoices());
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
    element("legend", { className: "settings-legend" }, `Theme of this ${HERE}`),
    ...choices.map(([choice, label]) => {
      const radio = element("input", { type: "radio", name: "theme", value: choice });
      radio.checked = choice === kept;
      radio.addEventListener("change", () => keepTheme(choice));
      return element("label", { className: "settings-choice" }, radio, label);
    }),
  );
}
