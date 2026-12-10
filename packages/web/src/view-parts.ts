// What an extension's views name that the page draws in its own way: the
// kind of a diff's line, a badge's colour, and its icons.

import type { IconName } from "./icons.ts";

export type DiffLineKind = "file" | "hunk" | "added" | "removed" | "context";

/** What a line of a unified diff is, to be coloured by. */
export function diffLineKind(line: string): DiffLineKind {
  if (line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("diff ")) return "file";
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "added";
  if (line.startsWith("-")) return "removed";
  return "context";
}

/** `color` when it is written `#rrggbb`: anything else could say more than a colour. */
export function badgeColor(color: string | undefined): string | undefined {
  return color !== undefined && /^#[0-9a-f]{6}$/i.test(color) ? color : undefined;
}

/** `link` when it leads to a web page, `http` or `https`: another could run in the page. */
export function webLink(link: string | undefined): string | undefined {
  if (link === undefined) return undefined;
  try {
    const url = new URL(link);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const VIEW_ICONS = new Map<string, IconName>([
  ["pull-request", "git-pull-request"],
  ["pull-request-draft", "git-pull-request-draft"],
  ["merged", "git-merge"],
  ["issue", "circle-dot"],
  ["issue-closed", "circle-check"],
  ["check", "check"],
  ["x", "x"],
  ["running", "loader"],
  ["skipped", "player-skip-forward"],
  ["comment", "message"],
  ["file", "file"],
  ["branch", "git-branch"],
  ["commit", "git-commit"],
  ["warning", "alert-triangle"],
  ["processor", "cpu"],
  ["graphics", "cpu"],
  ["memory", "database"],
  ["storage", "database"],
  ["usage", "gauge"],
  ["refresh", "refresh"],
]);

/** The page's icon for one an extension names; none for a name it does not know. */
export function viewIcon(name: string): IconName | undefined {
  return VIEW_ICONS.get(name);
}
