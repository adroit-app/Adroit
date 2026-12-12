// A machine's editable profiles and the literal form values a window holds.

import type { JsonChannel } from "./sessions.ts";
import { askOnce } from "./settings.ts";
import type { Terminal } from "./terminals.ts";

export interface MachineProfile {
  id: string;
  /** How the machine names the agent: its name, or its kind's. */
  label: string;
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

/**
 * What each kind of agent adroit-chat runs is set up with beyond what every
 * agent is: the folder holding its sign-in, a model, or an ACP command of
 * its own in place of a program.
 */
export const AGENT_KINDS = [
  { kind: "claude", label: "Claude Code", folder: "configDir", signIn: true },
  { kind: "codex", label: "Codex", folder: "home", signIn: true },
  { kind: "gemini", label: "Gemini CLI", model: "optional" },
  { kind: "qwen", label: "Qwen Code", model: "optional" },
  { kind: "opencode", label: "OpenCode" },
  { kind: "goose", label: "Goose" },
  { kind: "antigravity", label: "Antigravity CLI" },
  { kind: "pi", label: "Pi", model: "required" },
  { kind: "acp", label: "Custom ACP command", command: true },
] as const;
export type AgentKind = (typeof AGENT_KINDS)[number]["kind"];
interface KindShape {
  kind: AgentKind;
  label: string;
  folder?: "configDir" | "home";
  model?: "optional" | "required";
  command?: boolean;
  signIn?: boolean;
}
export function kindShape(kind: string): KindShape | undefined {
  return AGENT_KINDS.find((one) => one.kind === kind);
}

export interface ProfileFields {
  id: string;
  name: string;
  kind: AgentKind | "unsupported";
  program: string;
  folder: string;
  model: string;
  args: string;
  command: string;
  env: string;
  defaults: string;
}
const COMMON = ["id", "name", "kind", "program", "args", "env", "defaults"];
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === "string");
const table = (value: unknown): value is Record<string, string> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((one) => typeof one === "string");
const text = (value: unknown): string => (typeof value === "string" ? value : "");
function kind(definition?: Record<string, unknown>): ProfileFields["kind"] {
  if (!definition) return "claude";
  const shape = kindShape(text(definition.kind));
  if (!shape) return "unsupported";
  const optional = (key: string, ok: (value: unknown) => boolean) =>
    definition[key] == null || ok(definition[key]);
  const isText = (value: unknown) => typeof value === "string";
  const fits =
    optional("name", isText) &&
    optional("program", isText) &&
    optional("args", strings) &&
    optional("env", table) &&
    optional("defaults", table) &&
    (!shape.folder || optional(shape.folder, isText)) &&
    (!shape.model || optional("model", isText)) &&
    (!shape.command || strings(definition.command));
  return fits ? shape.kind : "unsupported";
}
const json = (value: unknown, empty: unknown) => JSON.stringify(value ?? empty, null, 2);
export function profileFields(profile?: MachineProfile): ProfileFields {
  const saved = profile?.definition;
  const shape = kindShape(text(saved?.kind));
  return {
    id: profile?.id ?? "",
    name: text(saved?.name),
    kind: kind(saved),
    program: text(saved?.program),
    folder: shape?.folder ? text(saved?.[shape.folder]) : "",
    model: text(saved?.model),
    args: json(saved?.args, []),
    command: json(saved?.command, []),
    env: json(saved?.env, {}),
    defaults: json(saved?.defaults, {}),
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
function values(
  input: string,
  label: string,
): { values: Record<string, string> } | { problem: string } {
  try {
    const parsed: unknown = JSON.parse(input);
    return table(parsed) && !JSON.stringify(parsed).includes("\\u0000")
      ? { values: parsed }
      : { problem: `${label} must be a JSON object of strings without NUL` };
  } catch {
    return { problem: `${label} must be a JSON object of strings` };
  }
}
/**
 * The agent the form describes, as adroit-chat describes agents: what is
 * left empty is left out, so the kind's own value holds.
 */
export function profileDefinition(
  fields: ProfileFields,
  base?: Record<string, unknown>,
): { definition: Record<string, unknown> } | { problem: string } {
  if (!/^[A-Za-z0-9_-]+$/.test(fields.id))
    return { problem: "Give the profile an id of letters, digits, - and _" };
  if (fields.kind === "unsupported")
    return { problem: "This profile needs a newer client to edit it" };
  const shape = kindShape(fields.kind);
  if (!shape) return { problem: "Choose the kind of agent" };
  const owned = [...COMMON, "configDir", "home", "model", "command"];
  const same = base !== undefined && kind(base) === fields.kind;
  if (base && !same && Object.keys(base).some((key) => !owned.includes(key)))
    return {
      problem:
        "This profile has additional settings; create a new profile to choose another agent kind",
    };
  if ([fields.name, fields.program, fields.folder, fields.model].some((one) => one.includes("\0")))
    return { problem: "Profile values must not contain NUL" };
  const definition: Record<string, unknown> = same ? { ...base } : {};
  for (const key of owned) if (key !== "id") delete definition[key];
  definition.kind = fields.kind;
  const put = (key: string, value: unknown, empty: boolean) => {
    if (!empty) definition[key] = value;
  };
  put("name", fields.name, !fields.name);
  if (shape.command) {
    const parsed = argv(fields.command, "ACP command");
    if ("problem" in parsed) return parsed;
    if (!parsed.args[0]) return { problem: "ACP command must start with the program to run" };
    definition.command = parsed.args;
  } else {
    const parsed = argv(fields.args, "Additional arguments");
    if ("problem" in parsed) return parsed;
    put("program", fields.program, !fields.program);
    put("args", parsed.args, parsed.args.length === 0);
  }
  if (shape.folder) {
    if (fields.folder && !fields.folder.startsWith("/"))
      return { problem: "Account folder must be an absolute path on this machine" };
    put(shape.folder, fields.folder, !fields.folder);
  }
  if (shape.model) {
    if (shape.model === "required" && !fields.model)
      return { problem: `${shape.label} needs a model` };
    put("model", fields.model, !fields.model);
  }
  for (const [key, label] of [
    ["env", "Environment"],
    ["defaults", "Session defaults"],
  ] as const) {
    const parsed = values(fields[key], label);
    if ("problem" in parsed) return parsed;
    put(key, parsed.values, Object.keys(parsed.values).length === 0);
  }
  return { definition };
}
export function signInLabel(state: unknown): string {
  return state === "signed_in" ? "Signed in" : state === "signed_out" ? "Signed out" : "Unknown";
}
