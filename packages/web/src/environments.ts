// The environments of each machine as this browser lists them: what the
// machine told last, the names given here, and those hidden from here.

import type { DeviceStorage } from "./device.ts";

/** The id of the environment every machine has. */
export const DEFAULT = "default";
const LONGEST_ID = 16;

const TOLD = "adroit.environments.told";
export const NAMES = "adroit.environments.names";
export const HIDDEN = "adroit.environments.hidden";

/** An environment as its machine tells it. */
export interface Environment {
  id: string;
  name: string;
  /** Why it cannot be used, while it cannot. */
  problem?: string;
}

export type EnvironmentsRequest =
  | { op: "list" }
  | { op: "watch" }
  | { op: "add"; id: string; name?: string }
  | { op: "rename"; id: string; name: string }
  | { op: "delete"; id: string }
  | { op: "move_workspace"; from: string; to: string; path: string };

export type EnvironmentsReply =
  | { op: "environments"; environments: Environment[] }
  | { op: "moved"; sessions: MovedSession[] }
  | { op: "refused"; reason: string };

/** A session that went with a moved workspace; `was` is its code before, when it got another. */
export interface MovedSession {
  id: string;
  code?: string;
  was?: string;
}

/** An environment as this browser lists it. */
export interface Listed {
  id: string;
  /** What the page knows it by, among those of every machine. */
  key: string;
  /** What heads its work in the tree. */
  name: string;
  /** Its machine's name, where that is not what it is headed by. */
  machine?: string;
  /** What it is called away from the tree. */
  title: string;
  problem?: string;
}

/** One hidden from this browser, with what it and its machine were called. */
export interface Hidden {
  server: string;
  id: string;
  name: string;
  machine: string;
}

/** What the page knows the environment `id` of the machine `server` by; the machine itself, by its default one. */
export function environmentKey(server: string, id: string): string {
  return id === DEFAULT ? server : `${server}@${id}`;
}

/** The fingerprint of the machine whose environment `key` names. */
export function machineOf(key: string): string {
  return key.split("@", 1)[0] ?? key;
}

/** What to list of the machine `server`, called `machine`, which told it holds `told`. */
export function listedHere(
  storage: DeviceStorage,
  server: string,
  machine: string,
  told: readonly Environment[],
): Listed[] {
  const hidden = new Set(
    loadHidden(storage)
      .filter((one) => one.server === server)
      .map((one) => one.id),
  );
  const first = told.find((one) => one.id === DEFAULT) ?? { id: DEFAULT, name: "Default" };
  const others = told.filter((one) => one.id !== DEFAULT);
  return [first, ...others.filter((one) => !hidden.has(one.id))].map((one) => {
    const kept = {
      id: one.id,
      key: environmentKey(server, one.id),
      ...(one.problem === undefined ? {} : { problem: one.problem }),
    };
    if (others.length === 0) return { ...kept, name: machine, title: machine };
    const name = named(storage, server, one);
    return { ...kept, name, machine, title: `${name} · ${machine}` };
  });
}

export function named(storage: DeviceStorage, server: string, told: Environment): string {
  const name = names(storage)[environmentKey(server, told.id)];
  return typeof name === "string" ? name : told.name;
}

/** Names the environment `id` of the machine `server` in this browser. */
export function nameHere(storage: DeviceStorage, server: string, id: string, name: string): void {
  storage.setItem(NAMES, JSON.stringify({ ...names(storage), [environmentKey(server, id)]: name }));
}

export function loadHidden(storage: DeviceStorage): Hidden[] {
  const kept = read(storage, HIDDEN);
  if (!Array.isArray(kept)) return [];
  return kept.filter(
    (one): one is Hidden =>
      typeof one?.server === "string" &&
      typeof one.id === "string" &&
      typeof one.name === "string" &&
      typeof one.machine === "string",
  );
}

export function hideEnvironment(storage: DeviceStorage, hidden: Hidden): void {
  showEnvironment(storage, hidden.server, hidden.id);
  storage.setItem(HIDDEN, JSON.stringify([...loadHidden(storage), hidden]));
}

export function showEnvironment(storage: DeviceStorage, server: string, id: string): void {
  const hidden = loadHidden(storage);
  const left = hidden.filter((one) => one.server !== server || one.id !== id);
  if (left.length !== hidden.length) storage.setItem(HIDDEN, JSON.stringify(left));
}

/** Forgets what was kept here of the machine `server`'s environments that are not in `told`. */
export function forgetGone(
  storage: DeviceStorage,
  server: string,
  told: readonly Environment[],
): void {
  const ids = new Set([DEFAULT, ...told.map((one) => one.id)]);
  for (const one of loadHidden(storage))
    if (one.server === server && !ids.has(one.id)) showEnvironment(storage, server, one.id);
  const kept = Object.entries(names(storage));
  const keys = new Set([...ids].map((id) => environmentKey(server, id)));
  const left = kept.filter(([key]) => machineOf(key) !== server || keys.has(key));
  if (left.length !== kept.length) storage.setItem(NAMES, JSON.stringify(Object.fromEntries(left)));
}

/** What the machine `server` told last; its default environment alone before it told any. */
export function toldLast(storage: DeviceStorage, server: string): Environment[] {
  const told = record(read(storage, TOLD))[server];
  const kept = Array.isArray(told)
    ? told.filter(
        (one): one is Environment => typeof one?.id === "string" && typeof one.name === "string",
      )
    : [];
  return kept.length === 0 ? [{ id: DEFAULT, name: "Default" }] : kept;
}

export function keepTold(
  storage: DeviceStorage,
  server: string,
  told: readonly Environment[],
): void {
  storage.setItem(TOLD, JSON.stringify({ ...record(read(storage, TOLD)), [server]: told }));
}

/** An id to offer for an environment called `name`; empty where the name gives none. */
export function idFor(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, LONGEST_ID + 1)
    .replace(/^-/, "")
    .slice(0, LONGEST_ID)
    .replace(/-$/, "");
}

/** Why an environment cannot be added under `id` beside `taken`, if it cannot. */
export function addable(id: string, taken: readonly string[]): string | undefined {
  if (!/^[a-z0-9-]{1,16}$/.test(id))
    return `Give an id of up to ${LONGEST_ID} lower-case letters, digits and hyphens.`;
  return taken.includes(id) ? `The machine already has an environment ${id}.` : undefined;
}

function names(storage: DeviceStorage): Record<string, unknown> {
  return record(read(storage, NAMES));
}

function record(kept: unknown): Record<string, unknown> {
  return typeof kept === "object" && kept !== null && !Array.isArray(kept) ? { ...kept } : {};
}

function read(storage: DeviceStorage, key: string): unknown {
  try {
    return JSON.parse(storage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

/**
 * What each of `environments` is called beside the others: with its id where
 * another is called alike, or every one with its id where that is still not
 * enough, as no id holds a space or a parenthesis.
 */
export function distinctNames(environments: readonly { id: string; name: string }[]): string[] {
  const names = environments.map(({ id, name }) =>
    environments.some((other) => other.id !== id && other.name === name) ? `${name} (${id})` : name,
  );
  return new Set(names).size === names.length
    ? names
    : environments.map(({ id, name }) => `${name} (${id})`);
}
