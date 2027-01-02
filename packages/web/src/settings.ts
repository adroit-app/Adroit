// The settings of a machine and of the extensions it runs, on the `settings` stream
// (crates/protocol/src/extension.rs).

import type { JsonChannel } from "./sessions.ts";
import type { ThemeFile } from "./themes.ts";

/** What values a setting takes. */
export type SettingKind =
  { type: "boolean" } | { type: "number" } | { type: "string" } | { type: "choice"; of: string[] };

/** One setting as its extension declares it, and its value now. */
export type SettingShown = { key: string; title: string; value: unknown } & SettingKind;

/** An extension the machine runs, and its settings. */
export interface Configured {
  id: string;
  settings: SettingShown[];
  /** The sections it adds to the details of a worktree; left out by a server older than them. */
  sections?: { id: string; title: string }[];
  /** What it is called and what it does, as its manifest says. */
  name?: string;
  about?: string;
  version?: string;
  /** Beside the work, as one left out does, or on the computer the desktop app runs on. */
  runs?: "machine" | "window";
  /** What it asks to reach of what Adroit mediates. */
  permissions?: string[];
  /** Whether it is run; one left out is. */
  enabled?: boolean;
  /** Whether it comes with Adroit, as one left out does, or was installed, and from where. */
  builtin?: boolean;
  from?: string;
  /** Why it does not work though it is on. */
  problem?: string;
}

/** How a terminal's program is started: its command, empty for Adroit's own choice, and its variables. */
export interface Program {
  command: string[];
  env: Record<string, string>;
}

/** The machine's own settings, as its settings file holds them. */
export interface MachineSettings {
  keep_awake: boolean;
  scratch_dir: string;
  picker: { ghq: boolean; roots: string[] };
  shell: Program;
  neovim: Program;
  /** Left out by a server older than the setting. */
  serve_page?: boolean;
  /** Left out by a server older than the setting. */
  announce?: boolean;
  /** Left out by a server older than the setting. */
  sites_address?: string;
  /** Left out by a server that offers them on a session instead. */
  delegation?: { enabled: boolean; requests: boolean };
}

/** One change to the machine's own settings. */
export type MachineChange =
  | { key: "keep_awake"; value: boolean }
  | { key: "scratch_dir"; value: string }
  | { key: "picker_ghq"; value: boolean }
  | { key: "picker_roots"; value: string[] }
  | { key: "shell"; value: Program }
  | { key: "neovim"; value: Program }
  | { key: "serve_page"; value: boolean }
  | { key: "announce"; value: boolean }
  | { key: "sites_address"; value: string }
  | { key: "delegation_enabled"; value: boolean }
  | { key: "delegation_requests"; value: boolean };

export type SettingsRequest =
  | { op: "list" }
  | { op: "set"; extension: string; key: string; value: unknown }
  | { op: "enable"; extension: string; on: boolean }
  | { op: "inspect"; from: string }
  | { op: "install"; from: string }
  | { op: "uninstall"; extension: string }
  | { op: "machine" }
  | { op: "set_machine"; change: MachineChange }
  | { op: "themes" };

export type SettingsReply =
  | { op: "listed"; extensions: Configured[] }
  | { op: "machine"; settings: MachineSettings }
  | { op: "set" }
  | { op: "inspected"; extension: Configured }
  | { op: "themes"; folder: string; themes: ThemeFile[] }
  | { op: "refused"; reason: string };

/** Sends `request` on `stream`, which answers once, and gives the answer. */
export async function askOnce<Reply>(
  stream: JsonChannel,
  request: unknown,
  unanswered: Reply,
): Promise<Reply> {
  try {
    await stream.sendJson(request);
    return (await stream.recvJson<Reply>()) ?? unanswered;
  } finally {
    stream.close();
  }
}

/** Asks `request` of the machine's settings on `stream`. */
export function askSettings(stream: JsonChannel, request: SettingsRequest): Promise<SettingsReply> {
  return askOnce<SettingsReply>(stream, request, {
    op: "refused",
    reason: "the machine did not answer",
  });
}

/** The value `typed` is for `setting`, or why it is none. */
export function settingValue(
  setting: SettingShown,
  typed: string | boolean,
): { value: unknown } | { problem: string } {
  switch (setting.type) {
    case "boolean":
      return { value: typed === true };
    case "number": {
      const text = String(typed).trim();
      const number = Number(text);
      return text === "" || !Number.isFinite(number)
        ? { problem: `${setting.title} is a number` }
        : { value: number };
    }
    case "string":
      return { value: String(typed) };
    case "choice":
      return setting.of.includes(String(typed))
        ? { value: String(typed) }
        : { problem: `${setting.title} is one of ${setting.of.join(", ")}` };
  }
}
