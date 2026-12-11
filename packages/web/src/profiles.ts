// A machine's editable profiles and the literal form values a window holds.

import type { JsonChannel } from "./sessions.ts";
import { askOnce } from "./settings.ts";
import type { Terminal } from "./terminals.ts";

export interface MachineProfile {
  id: string;
  definition: Record<string, unknown>;
  revision: string;
}
export interface ProfileCatalog {
  revision: string;
  default_profile: string | null;
  profiles: MachineProfile[];
}
export type ProfileEdit =
  | { kind: "save"; id: string; definition: Record<string, unknown> }
  | { kind: "remove"; id: string }
  | { kind: "default"; profile: string | null };
export type ProfilesRequest =
  | { op: "list" }
  | { op: "edit"; revision: string; change: ProfileEdit }
  | { op: "status"; profile: string; revision: string }
  | { op: "login"; profile: string; revision: string; cols: number; rows: number };
export type ProfilesReply =
  | { op: "listed"; catalog: ProfileCatalog }
  | { op: "status"; profile: string; status: unknown }
  | { op: "login"; terminal: Terminal }
  | { op: "refused"; reason: string };
export type AskProfiles = (request: ProfilesRequest) => Promise<ProfilesReply>;
export function askProfiles(stream: JsonChannel, request: ProfilesRequest): Promise<ProfilesReply> {
  return askOnce(stream, request, {
    op: "refused",
    reason: "the machine did not answer the profile request",
  });
}

export interface ProfileFields {
  name: string;
  kind: "claude" | "codex" | "pi" | "opencode" | "command" | "unsupported";
  program: string;
  home: string;
  model: string;
  permissionMode: string;
  args: string;
  command: string;
  sdk: string;
}
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === "string");
const text = (value: unknown): string => (typeof value === "string" ? value : "");
function kind(definition?: Record<string, unknown>): ProfileFields["kind"] {
  if (!definition) return "claude";
  if (
    definition.adapter === "claude" ||
    definition.adapter === "codex" ||
    definition.adapter === "pi" ||
    definition.adapter === "opencode"
  ) {
    if (
      [definition.program, definition.home, definition.model].some(
        (one) => one != null && typeof one !== "string",
      ) ||
      (definition.args !== undefined && !strings(definition.args)) ||
      (definition.adapter === "claude" &&
        definition.permission_mode != null &&
        typeof definition.permission_mode !== "string")
    )
      return "unsupported";
    return definition.adapter;
  }
  return definition.adapter === undefined &&
    strings(definition.command) &&
    typeof definition.acp_sdk === "string"
    ? "command"
    : "unsupported";
}
export function profileFields(profile?: MachineProfile): ProfileFields {
  const saved = profile?.definition;
  return {
    name: profile?.id ?? "",
    kind: kind(saved),
    program: text(saved?.program),
    home: text(saved?.home),
    model: text(saved?.model),
    permissionMode: text(saved?.permission_mode),
    args: JSON.stringify(saved?.args ?? [], null, 2),
    command: JSON.stringify(saved?.command ?? [], null, 2),
    sdk: text(saved?.acp_sdk),
  };
}
function argv(input: string, label: string): { args: string[] } | { problem: string } {
  try {
    const args: unknown = JSON.parse(input);
    return strings(args) && args.every((one) => !one.includes("\0"))
      ? { args }
      : { problem: `${label} must be a JSON array of strings without NUL` };
  } catch {
    return { problem: `${label} must be a JSON array of strings` };
  }
}
export function profileDefinition(
  fields: ProfileFields,
  base?: Record<string, unknown>,
): { definition: Record<string, unknown> } | { problem: string } {
  if (!fields.name.trim() || /\p{Cc}/u.test(fields.name))
    return { problem: "Give the profile a name without control characters" };
  if (fields.kind === "unsupported")
    return { problem: "This profile needs a newer client to edit it" };
  const same = base !== undefined && kind(base) === fields.kind;
  const known = new Set([
    "adapter",
    "home",
    "program",
    "model",
    "permission_mode",
    "args",
    "command",
    "acp_sdk",
  ]);
  if (base && !same && Object.keys(base).some((key) => !known.has(key)))
    return {
      problem:
        "This profile has additional settings; create a new profile to choose another agent type",
    };
  const definition: Record<string, unknown> = same ? { ...base } : {};
  if (fields.kind === "command") {
    const parsed = argv(fields.command, "ACP command");
    if ("problem" in parsed) return parsed;
    if (!parsed.args[0]) return { problem: "ACP command must start with the program to run" };
    if (!fields.sdk.trim() || fields.sdk.includes("\0"))
      return { problem: "Enter the ACP SDK revision used by the command" };
    return { definition: { ...definition, command: parsed.args, acp_sdk: fields.sdk } };
  }
  const parsed = argv(fields.args, "Additional arguments");
  if ("problem" in parsed) return parsed;
  if ((fields.kind === "pi" || fields.kind === "opencode") && fields.home)
    return { problem: "Account directory is unavailable for this adapter" };
  if (fields.kind === "opencode" && fields.model)
    return { problem: "Choose OpenCode's model through its startup options" };
  if (
    [fields.program, fields.home, fields.model, fields.permissionMode].some((one) =>
      one.includes("\0"),
    )
  )
    return { problem: "Profile values must not contain NUL" };
  if (
    fields.home &&
    !fields.home.startsWith("/") &&
    fields.home !== "~" &&
    !fields.home.startsWith("~/")
  )
    return { problem: "Account directory must be absolute or under ~/ on this machine" };
  return {
    definition: {
      ...definition,
      adapter: fields.kind,
      program: fields.program || null,
      home: fields.home || null,
      model: fields.model || null,
      permission_mode:
        fields.kind === "claude"
          ? fields.permissionMode || null
          : same
            ? (base?.permission_mode ?? null)
            : null,
      args: parsed.args,
    },
  };
}
export function signInLabel(state: unknown): string {
  return state === "signed_in" ? "Signed in" : state === "signed_out" ? "Signed out" : "Unknown";
}
