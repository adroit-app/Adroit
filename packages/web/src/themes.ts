// The named themes Adroit offers, in Ghostty's theme format, and the page's
// colours each gives.

export type ThemeKind = "light" | "dark";

export interface Theme {
  name: string;
  kind: ThemeKind;
  /** The sixteen colours, `#rrggbb`. */
  palette: string[];
  background: string;
  foreground: string;
}

/** The theme of each kind drawn when none is chosen: the page's own colours. */
export const DEFAULT_THEMES: Readonly<Record<ThemeKind, string>> = {
  dark: "Nightfox",
  light: "Catppuccin Latte",
};

const COLOUR = /^#[0-9a-f]{6}$/i;

/** The theme `text` holds, named `name`; none when a colour is missing. */
export function parseTheme(name: string, text: string): Theme | undefined {
  const palette: (string | undefined)[] = Array.from({ length: 16 });
  let background: string | undefined;
  let foreground: string | undefined;
  for (const line of text.split("\n")) {
    const [key = "", value = ""] = line.split("=", 2).map((part) => part.trim());
    if (key === "palette") {
      const [index = "", colour = ""] = line
        .slice(line.indexOf("=") + 1)
        .split("=")
        .map((part) => part.trim());
      const at = Number(index);
      if (Number.isInteger(at) && at >= 0 && at < 16 && COLOUR.test(colour)) palette[at] = colour;
    } else if (key === "background" && COLOUR.test(value)) background = value;
    else if (key === "foreground" && COLOUR.test(value)) foreground = value;
  }
  const colours = palette.filter((colour): colour is string => colour !== undefined);
  if (colours.length !== 16 || background === undefined || foreground === undefined)
    return undefined;
  const kind = luminance(background) < luminance(foreground) ? "dark" : "light";
  return { name, kind, palette: colours, background, foreground };
}

const files = import.meta.glob<string>(["../../../assets/themes/*", "!**/*.md"], {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Adroit's themes, by name. */
export const THEMES: readonly Theme[] = Object.entries(files)
  .map(([path, text]) => parseTheme(path.slice(path.lastIndexOf("/") + 1), text))
  .filter((theme): theme is Theme => theme !== undefined)
  .sort((a, b) => a.name.localeCompare(b.name));

/** The theme named `name`: one of Adroit's, else one of `own`. */
export function namedTheme(name: string, own: readonly Theme[] = []): Theme | undefined {
  const named = (theme: Theme) => theme.name === name;
  return THEMES.find(named) ?? own.find(named);
}

/** A file of the themes folder a machine keeps: its name and what it holds. */
export interface ThemeFile {
  name: string;
  text: string;
}

/** The themes `files` hold, and the names of those that are not one or take the name of one of Adroit's. */
export function ownThemes(files: readonly ThemeFile[]): { themes: Theme[]; wrong: string[] } {
  const themes: Theme[] = [];
  const wrong: string[] = [];
  for (const file of files) {
    const theme = namedTheme(file.name) ? undefined : parseTheme(file.name, file.text);
    if (theme) themes.push(theme);
    else wrong.push(file.name);
  }
  return { themes, wrong };
}

/** The page's colour properties, as `theme` draws them. */
export function pageColours(theme: Theme): Record<string, string> {
  const [, red, green, yellow, blue, magenta, cyan] = theme.palette as [string, ...string[]];
  const at = (colour: string | undefined) => colour ?? theme.foreground;
  const dark = theme.kind === "dark";
  const { background: ground, foreground: text } = theme;
  const toward = (share: number) => mix(ground, text, share);
  const tint = (colour: string | undefined, alpha: number) => rgba(at(colour), alpha);
  const tinted = (colour: string | undefined) => mix(ground, at(colour), 0.15);
  return {
    "color-scheme": theme.kind,
    "--ground": dark ? mix(ground, "#000000", 0.25) : mix(ground, "#ffffff", 0.4),
    "--panel": ground,
    "--raised": toward(0.06),
    "--select": toward(0.12),
    "--line": toward(0.1),
    "--line-strong": toward(0.15),
    "--focus-line": toward(0.18),
    "--focus-border": toward(0.25),
    "--text": text,
    "--text-2": mix(text, ground, 0.25),
    "--text-3": mix(text, ground, 0.35),
    "--text-4": mix(text, ground, 0.5),
    "--wait": at(yellow),
    "--run": at(blue),
    "--done": at(green),
    "--fail": at(red),
    "--coord": at(magenta),
    "--wait-tint": tint(yellow, 0.16),
    "--wait-tint-soft": tint(yellow, 0.09),
    "--run-tint": tint(blue, 0.16),
    "--run-tint-soft": tint(blue, 0.08),
    "--done-tint": tint(green, 0.14),
    "--fail-tint": tint(red, 0.14),
    "--shell": mix(at(magenta), at(red), 0.5),
    "--tint-run": tinted(blue),
    "--tint-done": tinted(green),
    "--tint-fail": tinted(red),
    "--tint-wait": tinted(yellow),
    "--tint-coord": tinted(magenta),
    "--scrim": dark ? "rgba(8, 9, 11, 0.6)" : "rgba(8, 9, 11, 0.3)",
    "--shadow": dark ? "rgba(0, 0, 0, 0.45)" : "rgba(0, 0, 0, 0.08)",
    "--usage-cpu": at(cyan),
    "--usage-context": at(cyan),
    "--usage-gpu": at(magenta),
    "--usage-memory": at(green),
    "--usage-storage": mix(at(yellow), at(red), 0.25),
  };
}

function channels(colour: string): [number, number, number] {
  const value = Number.parseInt(colour.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function luminance(colour: string): number {
  const [r, g, b] = channels(colour).map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function mix(from: string, to: string, share: number): string {
  const a = channels(from);
  const b = channels(to);
  return `#${a
    .map((channel, index) =>
      Math.round(channel + ((b[index] ?? channel) - channel) * share)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function rgba(colour: string, alpha: number): string {
  return `rgba(${channels(colour).join(", ")}, ${alpha})`;
}
