// The Appearance page: whether the page is light or dark, or as the system
// is, and the named theme each draws in, Adroit's or one of the user's own
// from the themes folder of the machine the settings are of; and which images
// Markdown is drawn with.

import { element } from "./dom.ts";
import type { AskSettings } from "./settings-fields.ts";
import { keepMarkdownImages, keptMarkdownImages } from "./markdown-images.ts";
import {
  action,
  choice,
  said as saidLine,
  settingGroup,
  settingRow,
  toggle,
} from "./settings-form.ts";
import { asked } from "./settings-general.ts";
import {
  keepNamedTheme,
  keepOwnFiles,
  keepTheme,
  keptOwn,
  keptOwnFiles,
  keptTheme,
  keptThemes,
  type ThemeChoice,
} from "./theme.ts";
import { ownThemes, THEMES, type Theme, type ThemeFile, type ThemeKind } from "./themes.ts";

const APPEARANCES: readonly (readonly [ThemeChoice, string])[] = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

/** The themes of `kind` to choose among, each by its name: Adroit's, then `own`. */
export function themeOptions(
  kind: ThemeKind,
  own: readonly Theme[] = [],
): (readonly [string, string])[] {
  return [...THEMES, ...own]
    .filter((theme) => theme.kind === kind)
    .map((theme) => [theme.name, theme.name]);
}

/**
 * The themes of one's own to keep once the folder was `read`: what it holds,
 * and of those `kept` before, each still `chosen`, so that the page is not
 * drawn differently because another machine's folder was read.
 */
export function keptOwnThemes(
  kept: readonly ThemeFile[],
  read: readonly ThemeFile[],
  chosen: readonly string[],
): ThemeFile[] {
  const named = new Set(read.map((file) => file.name));
  return [...read, ...kept.filter((file) => !named.has(file.name) && chosen.includes(file.name))];
}

export function appearancePage(ask?: AskSettings, machine = "this machine"): HTMLElement[] {
  const systemNow = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  // Drawn again when the themes folder is read, so its themes are offered.
  const light = element("div", { className: "settings-choices" });
  const dark = element("div", { className: "settings-choices" });
  const drawChoices = () => {
    const own = keptOwn();
    const named = keptThemes();
    const offered = (kind: ThemeKind, label: string) => {
      const select = choice(themeOptions(kind, own), named[kind], (name) =>
        keepNamedTheme(kind, name),
      );
      select.ariaLabel = label;
      return select;
    };
    light.replaceChildren(offered("light", "Light theme"));
    dark.replaceChildren(offered("dark", "Dark theme"));
  };
  drawChoices();
  return [
    settingGroup(
      undefined,
      settingRow(
        {
          label: "Appearance",
          hint: `For every machine. System follows the computer's appearance, now ${systemNow}; Light and Dark keep to one theme.`,
        },
        choice(APPEARANCES, keptTheme(), (value) => {
          const chosen = APPEARANCES.find(([one]) => one === value)?.[0] ?? "system";
          keepTheme(chosen);
        }),
      ),
      settingRow(
        {
          label: "Light theme",
          hint: "The colours while the appearance is light. A theme of your own goes in the themes folder, a file in Ghostty's theme format named as the theme.",
        },
        light,
      ),
      settingRow({ label: "Dark theme", hint: "The colours while the appearance is dark." }, dark),
      ...(ask ? [foldersRow(ask, machine, drawChoices)] : []),
    ),
    markdownGroup(),
  ];
}

/** Which images Markdown is drawn with, in conversations and documents alike. */
function markdownGroup(): HTMLElement {
  const kept = () => keptMarkdownImages();
  return settingGroup(
    "Markdown",
    settingRow(
      {
        label: "Local images",
        hint: "For every machine. Images on the machine within a conversation's folder or the folder of a document shown, and within the machine's temporary folders, where agents keep what they make; none elsewhere.",
      },
      toggle(kept().local, (local) => keepMarkdownImages({ ...kept(), local })),
    ),
    settingRow(
      {
        label: "Web images",
        hint: "Loading one tells its server that you read it.",
      },
      toggle(kept().web, (web) => keepMarkdownImages({ ...kept(), web })),
    ),
  );
}

/** The themes folder of the machine the settings are of, read when the page opens and again on asking. */
function foldersRow(ask: AskSettings, machine: string, drawn: () => void): HTMLElement {
  const said = saidLine();
  const hint = element("div", { className: "settings-hint" }, "Reading…");
  const read = () => {
    said.classList.remove("wrong");
    said.textContent = "";
    void asked(ask, { op: "themes" }).then((reply) => {
      if (reply.op !== "themes") {
        hint.textContent = "The themes folder cannot be read.";
        said.classList.add("wrong");
        said.textContent = reply.op === "refused" ? reply.reason : "";
        return;
      }
      hint.textContent = `${reply.folder} on ${machine}`;
      const named = keptThemes();
      keepOwnFiles(keptOwnThemes(keptOwnFiles(), reply.themes, [named.light, named.dark]));
      drawn();
      const { themes, wrong } = ownThemes(reply.themes);
      if (wrong.length > 0) {
        said.classList.add("wrong");
        said.textContent = `Not a theme: ${wrong.join(", ")}. Each needs the sixteen palette colours, a background and a foreground, under a name Adroit's themes do not take.`;
      } else
        said.textContent =
          themes.length === 0 ? "No theme of your own yet." : `${themes.length} of your own.`;
    });
  };
  read();
  const row = settingRow({ label: "Themes folder", said }, action("refresh", "Read again", read));
  row.querySelector(".settings-row-name")?.after(hint);
  return row;
}
