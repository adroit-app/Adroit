// The settings on a page of their own, as Adroit's Settings window lays them
// out: the machine's pages under its name, the app's for every machine below
// them, About apart at the foot, and the page chosen beside them.

import { keptIn } from "./app-shell.ts";
import { detailsPanelPage } from "./details-panel-page.ts";
import { element } from "./dom.ts";
import type { Editor } from "./editors.ts";
import { icon } from "./icons.ts";
import { keysEditor } from "./keys-editor.ts";
import type { MachinesHere } from "./machines-here.ts";
import { forgetPanel, keepPanel, keptPanel, sectionComponent } from "./panel.ts";
import type { AskProfiles } from "./profiles.ts";
import { profilesView } from "./profiles-view.ts";
import type { AskServer } from "./server.ts";
import type { Configured, SettingsReply } from "./settings.ts";
import { appearancePage } from "./settings-appearance.ts";
import { editorPage } from "./settings-editor.ts";
import { type ExtensionsParts, extensionPage, extensionsPage } from "./settings-extensions.ts";
import type { AskSettings } from "./settings-fields.ts";
import { type AtLogin, generalPage } from "./settings-general.ts";
import { machinesPage } from "./settings-machines.ts";
import {
  keptWhere,
  type NavEntry,
  type SettingsPlace,
  settingsHref,
  settingsNav,
  settingsTitle,
} from "./settings-nav.ts";
import { aboutPage, consolePage, windowPage } from "./settings-pages.ts";
import { type AskPairing, pairingPage } from "./settings-pairing.ts";
import { programsPage } from "./settings-programs.ts";
import { removedPage } from "./settings-removed.ts";
import type { Shell } from "./shell.ts";
import type { Terminal } from "./terminals.ts";
import "./settings.css";

export { needsLink, type SettingsPlace, settingsHref, settingsPlace } from "./settings-nav.ts";

export interface SettingsParts {
  /** What the machine, or the environment the settings are of, is called. */
  machine: string;
  /** The id of the environment they are of, where the machine has several. */
  environment?: string;
  /** Whether this window runs from the page that machine serves. */
  servesThisWindow?: boolean;
  /** Whether that machine's server starts at login, where the app runs on it. */
  atLogin?: AtLogin;
  done?: () => void;
  ask: AskSettings;
  /** Asks the app about the extensions it runs on its own computer, where it is the app. */
  askApp?: AskSettings;
  profileAsk?: AskProfiles;
  profileKey?: string;
  openTerminal?: (terminal: Terminal) => void;
  /** Asks the machine's server about itself. */
  askServer?: AskServer;
  /** The version of the app showing the page, where it is the app. */
  appVersion?: () => Promise<string>;
  /** Asks the machine to pair devices, and forget them. */
  askPairing?: AskPairing;
  /** The machines the window lists. */
  machines?: MachinesHere;
  /** The editors of the computer the app runs on, where it is the app. */
  editors?: () => Promise<readonly Editor[]>;
  /** A removed machine or environment was listed again. */
  restored?: () => void;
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
  const index = place === "general" && location.hash === (parts.at?.("#/settings") ?? "#/settings");
  const back = element(
    "a",
    {
      href: parts.at?.("#/settings") ?? "#/settings",
      className: "settings-back",
      ariaLabel: "Back to settings",
    },
    icon("chevron-left", 16),
    "Settings",
  );
  const done = element(
    "a",
    {
      href: parts.at?.("#/") ?? "#/",
      className: "settings-done",
      title: "Return to the conversation",
    },
    "Done",
  );
  if (parts.done)
    done.addEventListener("click", (event) => {
      event.preventDefault();
      parts.done?.();
    });
  const compact = element(
    "div",
    { className: "settings-compact-nav" },
    back,
    element("span", { className: "settings-index-title" }, "Settings"),
    done,
  );
  const pane = element("main", { className: "settings-pane" });
  const screen = element("div", { className: "settings-page" }, compact, nav, pane);
  screen.dataset.index = String(index);
  frame.center.replaceChildren(screen);
  frame.describes(false);
  frame.crumbs([
    { icon: "device-desktop", text: parts.machine },
    { icon: "settings", text: "Settings" },
  ]);

  let extensions: Configured[] = [];
  let appExtensions: Configured[] | undefined = parts.askApp && [];
  const named = () => [...extensions, ...(appExtensions ?? [])];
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
    const chevron = icon("chevron-right", 16);
    chevron.classList.add("settings-nav-chevron");
    link.append(chevron);
    if (on) link.ariaCurrent = "page";
    return link;
  };
  const drawNav = () => {
    const model = settingsNav({
      machine: parts.machine,
      environment: parts.environment !== undefined,
      shown,
      profiles,
      extensions,
      ...(appExtensions ? { appExtensions } : {}),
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
      extensions = runBy("machine", reply);
      unread =
        reply.op === "listed"
          ? undefined
          : reply.op === "refused"
            ? reply.reason
            : "The extensions' settings cannot be read";
      drawNav();
    });
    const appListed = Promise.resolve()
      .then((): SettingsReply | Promise<SettingsReply> =>
        parts.askApp ? parts.askApp({ op: "list" }) : { op: "listed", extensions: [] },
      )
      .catch((error: unknown): SettingsReply => refused(error));
    void appListed.then((reply) => {
      if (!current() || !parts.askApp) return;
      appExtensions = runBy("window", reply);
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
    return { listed, appListed };
  };
  refreshers.set(frame, () => void read());
  drawNav();
  const lists = read();

  const measure = element("div", { className: "settings-measure" });
  const title = element("h1", {}, settingsTitle(shown, named()));
  pane.replaceChildren(element("header", { className: "settings-pane-head" }, title), measure);
  const kept = keptWhere(shown, parts.machine, HERE);
  const body = page(
    shown,
    parts,
    lists,
    address,
    read,
    (to) => {
      shown = to;
      title.textContent = settingsTitle(shown, named());
      history.replaceState(null, "", address(to));
      drawNav();
    },
    () => void read(),
  );
  measure.replaceChildren(
    ...(kept === undefined ? [] : [element("p", { className: "settings-kept" }, kept)]),
    ...body,
  );
  void Promise.all([lists.listed, lists.appListed]).then(() => {
    if (frame.center.contains(title)) title.textContent = settingsTitle(shown, named());
  });
}

/** What the machine and the app answered about their extensions. */
interface Lists {
  listed: Promise<SettingsReply>;
  appListed: Promise<SettingsReply>;
}

function page(
  place: SettingsPlace,
  parts: SettingsParts,
  { listed, appListed }: Lists,
  address: (to: SettingsPlace) => string,
  read: () => Lists,
  chose: (to: SettingsPlace) => void,
  changed: () => void,
): HTMLElement[] {
  if (place === "general")
    return [
      generalPage(
        parts.machine,
        parts.ask,
        parts.environment,
        parts.servesThisWindow,
        parts.atLogin,
        parts.askServer,
      ),
    ];
  if (place === "programs") return [programsPage(parts.ask)];
  if (place === "connections")
    return [
      pairingPage(
        parts.machine,
        parts.askPairing ??
          (async () => ({ op: "refused", reason: "This machine has no pairing connection" })),
      ),
    ];
  if (place === "machines")
    return [
      parts.machines ? machinesPage(parts.machines) : note("This window lists one machine only"),
    ];
  if (place === "removed") return [removedPage(localStorage, parts.restored ?? (() => {}))];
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
  if (place === "appearance") return appearancePage(parts.ask, parts.machine);
  if (place === "window") return windowPage(HERE === "app");
  if (place === "console") return consolePage();
  if (place === "editor") return [editorPage(localStorage, parts.editors)];
  if (place === "details")
    return [
      detailsPanelPage(
        { read: keptPanel, keep: keepPanel, forget: forgetPanel },
        listed.then((reply) =>
          // A machine that cannot say is not taken for one without extensions.
          reply.op === "listed" && reply.extensions.some((one) => one.sections !== undefined)
            ? reply.extensions
                .filter((one) => one.enabled !== false)
                .flatMap((one) =>
                  (one.sections ?? []).map(({ id, title }) => ({
                    component: sectionComponent(one.id, id),
                    title,
                  })),
                )
            : Promise.reject(new Error("the machine does not list them")),
        ),
      ),
    ];
  if (place === "keys") return [keysEditor()];
  if (place === "about") return aboutPage(parts.machine, parts.askServer, parts.appVersion);
  const ofApp = place === "app-extensions" || place.startsWith("app-extension:");
  const list: SettingsPlace = ofApp ? "app-extensions" : "extensions";
  const body = element("div", { className: "settings-extension" }, note("Reading the extensions…"));
  let latest: Promise<SettingsReply> | undefined;
  const draw = (reading: Promise<SettingsReply>) => {
    latest = reading;
    void reading.then((reply) => {
      // Answers may come out of order; only the last asked tells how it is now.
      if (reading !== latest) return;
      if (reply.op !== "listed") {
        body.replaceChildren(
          note(reply.op === "refused" ? reply.reason : "The extensions cannot be read"),
        );
        return;
      }
      const here = runBy(ofApp ? "window" : "machine", reply);
      const extensions: ExtensionsParts = {
        runs: ofApp ? "window" : "machine",
        ask: ofApp ? (parts.askApp ?? parts.ask) : parts.ask,
        on: ofApp ? "this computer" : parts.machine,
        lead: ofApp
          ? "What runs on the computer in front of you, for the files and sessions of every machine: the editors files open in."
          : `What runs beside the work on ${parts.machine}, and is seen from every window of it.`,
        href: (id) => address(ofApp ? `app-extension:${id}` : `extension:${id}`),
        changed: () => {
          const again = read();
          draw(ofApp ? again.appListed : again.listed);
        },
      };
      if (place === list) {
        body.replaceChildren(...extensionsPage(here, extensions));
        return;
      }
      const id = place.slice(place.indexOf(":") + 1);
      const one = here.find((found) => found.id === id);
      body.replaceChildren(
        ...(one === undefined
          ? [note("There is no extension by that name here")]
          : extensionPage(one, address(list), extensions)),
      );
    });
  };
  draw(ofApp ? appListed : listed);
  return [body];
}

/** The extensions `reply` lists that run beside the work, or for the app. */
function runBy(runs: "machine" | "window", reply: SettingsReply): Configured[] {
  return reply.op === "listed"
    ? reply.extensions.filter((one) => (one.runs ?? "machine") === runs)
    : [];
}

function refused(error: unknown): SettingsReply {
  return { op: "refused", reason: error instanceof Error ? error.message : String(error) };
}

function note(text: string): HTMLElement {
  return element("p", { className: "settings-note" }, text);
}
