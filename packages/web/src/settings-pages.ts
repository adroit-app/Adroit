// The app's own settings pages, kept where the page is for every machine:
// the window, the console panel, and the page about Adroit.

import { element } from "./dom.ts";
import type { AskServer } from "./server.ts";
import {
  choice,
  numberField,
  said as saidLine,
  settingGroup,
  settingRow,
  textField,
  toggle,
} from "./settings-form.ts";
import { keepFont, keptFont, terminalFont } from "./theme.ts";
import {
  keepNotify,
  keepZoom,
  keptNotify,
  keptZoom,
  ZOOM_LEVELS,
  zoomLabel,
} from "./window-settings.ts";

/** The Window page; the zoom only where the app draws the page, as a browser zooms itself. */
export function windowPage(app: boolean): HTMLElement[] {
  const notifySaid = saidLine();
  const notify = toggle(keptNotify(), (on) => {
    keepNotify(on);
    notifySaid.classList.toggle("wrong", false);
    notifySaid.textContent = "";
    if (!on || !("Notification" in globalThis)) return;
    const told = (permission: NotificationPermission) => {
      if (permission !== "denied") return;
      notifySaid.classList.add("wrong");
      notifySaid.textContent = "Notifications are turned off for it in the system's settings.";
    };
    if (Notification.permission === "default") void Notification.requestPermission().then(told);
    else told(Notification.permission);
  });
  return [
    settingGroup(
      undefined,
      ...(app
        ? [
            settingRow(
              {
                label: "Zoom",
                hint: "How large the windows draw everything; Actual Size in the View menu comes back to it.",
              },
              choice(
                ZOOM_LEVELS.map((level) => [String(level), zoomLabel(level)] as const),
                String(keptZoom()),
                (value) => keepZoom(Number(value)),
              ),
            ),
          ]
        : []),
      settingRow(
        {
          label: "Notify when a session waits or finishes",
          hint: "A notification when a session starts waiting on you, or finishes a turn, while the window is not in front.",
          said: notifySaid,
        },
        notify,
      ),
    ),
  ];
}

/** Families offered to type, among those monospace faces most systems have. */
const FAMILIES = [
  "SF Mono",
  "Menlo",
  "Monaco",
  "JetBrains Mono",
  "Fira Code",
  "Cascadia Code",
  "Iosevka Term",
  "Hack",
  "Source Code Pro",
  "DejaVu Sans Mono",
];

export function consolePage(): HTMLElement[] {
  const kept = keptFont();
  const keep = (family: string, size: string) => {
    const font = terminalFont(JSON.stringify({ family, size: Number(size) }));
    keepFont(font);
    familyField.value = font.family ?? "";
    sizeField.value = String(font.size);
  };
  const familyField = textField({
    value: kept.family ?? "",
    placeholder: "Adroit's own",
    changed: (family) => keep(family, sizeField.value),
  });
  const offered = element(
    "datalist",
    { id: "settings-font-families" },
    ...FAMILIES.map((family) => element("option", { value: family })),
  );
  familyField.setAttribute("list", offered.id);
  familyField.name = "terminal-font";
  const sizeField = numberField({
    value: String(kept.size),
    min: 10,
    max: 24,
    changed: (size) => keep(familyField.value, size),
  });
  sizeField.name = "terminal-font-size";
  return [
    settingGroup(
      "Console",
      settingRow(
        {
          label: "Font",
          hint: "The family terminals are drawn in, as the system names it; empty for Adroit's own, which stands behind any other for Nerd Font glyphs.",
        },
        familyField,
        offered,
      ),
      settingRow(
        { label: "Size", hint: "In pixels; terminals opened from now on take it." },
        sizeField,
      ),
    ),
  ];
}

/** What runs, the app apart from the server on `machine`: the two can differ. */
export function versionLines(
  machine: string,
  app: string | undefined,
  server: string | undefined,
): string[] {
  if (app === undefined)
    return [server === undefined ? "adroit-next" : `adroit-next ${server} on ${machine}`];
  return [
    `adroit-next ${app}`,
    ...(server === undefined ? [] : [`Server ${server} on ${machine}`]),
  ];
}

export function aboutPage(
  machine: string,
  ask: AskServer | undefined,
  appVersion: (() => Promise<string>) | undefined,
): HTMLElement[] {
  const versions = element("div");
  let app: string | undefined;
  let server: string | undefined;
  const draw = () =>
    versions.replaceChildren(
      ...versionLines(machine, app, server).map((line) =>
        element("p", { className: "about-version" }, line),
      ),
    );
  draw();
  void appVersion?.()
    .then((version) => {
      app = version;
      draw();
    })
    .catch((error: unknown) => console.debug("The app did not say its version", error));
  void ask?.({ op: "about" })
    .then((reply) => {
      if (reply.op !== "about") return;
      server = reply.version;
      draw();
    })
    .catch((error: unknown) => console.debug("The server did not say its version", error));
  return [
    element(
      "div",
      { className: "about" },
      element("h1", { className: "about-name" }, "Adroit"),
      versions,
      element(
        "p",
        { className: "about-tagline" },
        "Drive any coding agent over ACP, from the desktop, a browser or an iPhone.",
      ),
    ),
    element("p", { className: "about-credit" }, "Alisue · MIT License"),
  ];
}
