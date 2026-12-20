// The Extensions pages: the extensions a machine runs, or the ones the app
// runs on its own computer, turned on and off, installed and uninstalled.

import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import type { Configured, SettingsReply } from "./settings.ts";
import { type AskSettings, extensionFields } from "./settings-fields.ts";
import {
  action,
  said as saidLine,
  settingGroup,
  settingRow,
  settingsNote,
  textField,
  toggle,
} from "./settings-form.ts";
import { extensionName } from "./settings-nav.ts";

export interface ExtensionsParts {
  /** Whether these run beside the work, or on the app's computer. */
  runs: "machine" | "window";
  ask: AskSettings;
  /** What runs them, as the page says it: a machine's name, or "this computer". */
  on: string;
  /** What belongs here, said at the top of the list. */
  lead: string;
  /** The address of an extension's own page. */
  href(id: string): string;
  /** Told once one was turned on or off, installed or uninstalled. */
  changed(): void;
}

/** What asking came to, as words for the user; nothing when it was done. */
async function problemOf(asked: Promise<SettingsReply>): Promise<string | undefined> {
  try {
    const reply = await asked;
    return reply.op === "refused" ? reply.reason : undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function onSwitch(one: Configured, parts: ExtensionsParts, said: HTMLElement): HTMLInputElement {
  const input = toggle(one.enabled !== false, async (on) => {
    input.disabled = true;
    said.classList.remove("wrong");
    said.textContent = "";
    const problem = await problemOf(parts.ask({ op: "enable", extension: one.id, on }));
    input.disabled = false;
    if (problem === undefined) return parts.changed();
    input.checked = !on;
    said.classList.add("wrong");
    said.textContent = problem;
  });
  input.ariaLabel = `Run ${extensionName(one)}`;
  return input;
}

function listed(one: Configured, parts: ExtensionsParts): HTMLElement {
  const said = saidLine();
  const name = element(
    "a",
    { className: "settings-row-name extension-name", href: parts.href(one.id) },
    extensionName(one),
  );
  const open = element(
    "a",
    {
      className: "extension-open",
      href: parts.href(one.id),
      title: `${extensionName(one)}'s settings`,
      ariaLabel: `${extensionName(one)}'s settings`,
    },
    icon("chevron-right", 16),
  );
  const mark = icon("puzzle", 18);
  mark.classList.add("extension-mark");
  return element(
    "div",
    { className: `settings-row extension-row${one.enabled === false ? " off" : ""}` },
    mark,
    element(
      "div",
      { className: "settings-row-label" },
      name,
      ...(one.about ? [element("div", { className: "settings-hint" }, one.about)] : []),
      ...(one.problem ? [element("div", { className: "settings-said wrong" }, one.problem)] : []),
      said,
    ),
    element("div", { className: "settings-row-control" }, onSwitch(one, parts, said), open),
  );
}

/** What `one` asks to reach, in words. */
function reaches(one: Configured): string {
  const asked = (one.permissions ?? []).map(
    (name) =>
      ({ vcs: "the repositories worked on", agents: "the agents and their accounts" })[name] ??
      name,
  );
  return asked.length === 0
    ? "Asks Adroit for nothing more"
    : `Asks Adroit for ${asked.join(", ")}`;
}

/** Where an extension to install is named, and what was found there, before it is installed. */
function installing(parts: ExtensionsParts): HTMLElement {
  const said = saidLine();
  const found = element("div", { className: "settings-requests" });
  const fail = (problem: string) => {
    said.classList.add("wrong");
    said.textContent = problem;
  };
  const look = async () => {
    const from = field.value.trim();
    if (from === "") return field.focus();
    find.disabled = true;
    found.replaceChildren();
    said.classList.remove("wrong");
    said.textContent = "Looking…";
    const reply = await parts
      .ask({ op: "inspect", from })
      .catch((error: unknown): SettingsReply => ({ op: "refused", reason: String(error) }));
    find.disabled = false;
    if (reply.op !== "inspected")
      return fail(reply.op === "refused" ? reply.reason : "No extension was found there");
    const one = reply.extension;
    if ((one.runs ?? "machine") !== parts.runs)
      return fail(
        parts.runs === "machine"
          ? `${extensionName(one)} is for the desktop app: install it on the page of Extensions under All machines, in the app.`
          : `${extensionName(one)} runs beside the work: install it on the page of Extensions of a machine.`,
      );
    said.textContent = "";
    const outcome = saidLine();
    const install = action("plus", "Install", async () => {
      install.disabled = true;
      outcome.textContent = "Installing…";
      const problem = await problemOf(parts.ask({ op: "install", from }));
      if (problem === undefined) return parts.changed();
      install.disabled = false;
      outcome.classList.add("wrong");
      outcome.textContent = problem;
    });
    install.classList.add("primary");
    found.replaceChildren(
      settingRow(
        {
          label: `${extensionName(one)} ${one.version ?? ""}`.trim(),
          hint: `${one.id} · ${reaches(one)}. It runs as a program of yours on ${parts.on}, so install only what you trust.`,
          said: outcome,
        },
        install,
      ),
    );
  };
  const field = textField({
    value: "",
    placeholder: "https://github.com/… or ~/folder",
    mono: true,
    changed: () => {},
  });
  const find = action("search", "Look", () => void look());
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) void look();
  });
  return settingGroup(
    "Install",
    settingRow(
      {
        label: "From",
        hint: `A repository's address, or a folder on ${parts.on}.`,
        said,
      },
      field,
      find,
    ),
    found,
  );
}

export function extensionsPage(
  extensions: readonly Configured[],
  parts: ExtensionsParts,
): HTMLElement[] {
  const own = extensions.filter((one) => one.builtin !== false);
  const installed = extensions.filter((one) => one.builtin === false);
  return [
    settingsNote(parts.lead),
    settingGroup(
      "Installed",
      ...(installed.length === 0
        ? [settingRow({ label: "None", hint: "Only those that come with Adroit run." })]
        : installed.map((one) => listed(one, parts))),
    ),
    installing(parts),
    settingGroup("Come with Adroit", ...own.map((one) => listed(one, parts))),
  ];
}

/** One extension's page: whether it runs, its settings, and what it is. */
export function extensionPage(
  one: Configured,
  list: string,
  parts: ExtensionsParts,
): HTMLElement[] {
  const said = saidLine();
  const back = element(
    "a",
    { className: "extension-back", href: list },
    icon("chevron-left", 14),
    "Extensions",
  );
  return [
    back,
    ...(one.about ? [settingsNote(one.about)] : []),
    settingGroup(
      undefined,
      settingRow(
        {
          label: "Run it",
          hint: `On ${parts.on}. What it adds is taken away while it is off.`,
          said,
        },
        onSwitch(one, parts, said),
      ),
    ),
    ...(one.settings.length === 0 ? [] : extensionFields(one, parts.ask)),
    settingGroup(
      "About",
      settingRow({
        label: `${one.id} ${one.version ?? ""}`.trim(),
        hint: `${one.builtin === false ? `Installed from ${one.from ?? "a folder"}` : "Comes with Adroit, and is updated with it"}. ${reaches(one)}.`,
      }),
      ...(one.builtin === false ? [uninstalling(one, list, parts)] : []),
    ),
  ];
}

function uninstalling(one: Configured, list: string, parts: ExtensionsParts): HTMLElement {
  const row = element("div", { className: "settings-requests" });
  const ask = () => {
    const said = saidLine();
    const cancel = element("button", { type: "button", className: "button" }, "Cancel");
    cancel.addEventListener("click", offer);
    const yes = action("trash", "Uninstall", async () => {
      yes.disabled = true;
      const problem = await problemOf(parts.ask({ op: "uninstall", extension: one.id }));
      if (problem === undefined) {
        parts.changed();
        location.hash = list;
        return;
      }
      yes.disabled = false;
      said.classList.add("wrong");
      said.textContent = problem;
    });
    yes.classList.add("danger");
    row.replaceChildren(
      settingRow(
        {
          label: `Uninstall ${extensionName(one)}?`,
          hint: "Its settings are forgotten too.",
          said,
        },
        cancel,
        yes,
      ),
    );
    cancel.focus();
  };
  const offer = () =>
    row.replaceChildren(
      settingRow(
        { label: "Uninstall", hint: `Take it off ${parts.on}.` },
        action("trash", "Uninstall…", ask),
      ),
    );
  offer();
  return row;
}
