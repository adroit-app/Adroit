// The settings of the extensions a machine runs, on the `settings` stream
// (crates/protocol/src/extension.rs).

import type { JsonChannel } from "./sessions.ts";

/** What values a setting takes. */
export type SettingKind =
  | { type: "boolean" }
  | { type: "number" }
  | { type: "string" }
  | { type: "choice"; of: string[] };

/** One setting as its extension declares it, and its value now. */
export type SettingShown = { key: string; title: string; value: unknown } & SettingKind;

/** An extension the machine runs, and its settings. */
export interface Configured {
  id: string;
  settings: SettingShown[];
}

export type SettingsRequest =
  | { op: "list" }
  | { op: "set"; extension: string; key: string; value: unknown };

export type SettingsReply =
  | { op: "listed"; extensions: Configured[] }
  | { op: "set" }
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
