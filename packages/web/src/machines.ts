// The other machines this browser paired with, kept in localStorage beside
// the device, and the addresses that name a page's place on one of them.

import type { DeviceStorage } from "./device.ts";

export const MACHINES = "adroit-next.machines";
const REMOVED = "adroit-next.machines.removed";

/** A machine besides the one that served the page. */
export interface Machine {
  /** The fingerprint of the machine's key. */
  server: string;
  /** Where it links browsers: a `wss:` URL. */
  address: string;
  /** What this window calls it. */
  name: string;
}

export function loadMachines(storage: DeviceStorage): Machine[] {
  return read(storage, MACHINES);
}

/** The machines removed from the list, which still admit this browser. */
export function loadRemoved(storage: DeviceStorage): Machine[] {
  return read(storage, REMOVED);
}

function read(storage: DeviceStorage, key: string): Machine[] {
  try {
    const kept: unknown = JSON.parse(storage.getItem(key) ?? "[]");
    if (!Array.isArray(kept)) return [];
    return kept.filter(
      (one): one is Machine =>
        typeof one?.server === "string" &&
        typeof one.address === "string" &&
        typeof one.name === "string",
    );
  } catch {
    return [];
  }
}

function save(storage: DeviceStorage, machines: readonly Machine[]): void {
  storage.setItem(MACHINES, JSON.stringify(machines));
}

/** Keeps `machine`; one kept already keeps its name and takes the new address. */
export function addMachine(storage: DeviceStorage, machine: Machine): void {
  const machines = loadMachines(storage);
  const kept = machines.find((one) => one.server === machine.server);
  if (kept) kept.address = machine.address;
  else machines.push(machine);
  save(storage, machines);
  forgetRemoved(storage, machine.server);
}

export function renameMachine(storage: DeviceStorage, server: string, name: string): void {
  save(
    storage,
    loadMachines(storage).map((one) => (one.server === server ? { ...one, name } : one)),
  );
}

export function removeMachine(storage: DeviceStorage, server: string): void {
  const gone = loadMachines(storage).find((one) => one.server === server);
  if (gone) {
    forgetRemoved(storage, server);
    storage.setItem(REMOVED, JSON.stringify([...loadRemoved(storage), gone]));
  }
  save(
    storage,
    loadMachines(storage).filter((one) => one.server !== server),
  );
}

/** Lists a removed machine again, as it was when removed. */
export function restoreMachine(storage: DeviceStorage, server: string): void {
  const back = loadRemoved(storage).find((one) => one.server === server);
  if (back) addMachine(storage, back);
}

function forgetRemoved(storage: DeviceStorage, server: string): void {
  const removed = loadRemoved(storage);
  if (removed.some((one) => one.server === server))
    storage.setItem(REMOVED, JSON.stringify(removed.filter((one) => one.server !== server)));
}

/**
 * Where the machine whose page is at `typed` links browsers. Only over HTTPS,
 * as the page itself is reached, but for this machine's own localhost.
 */
export function linkAddress(typed: string): string | undefined {
  const text = typed.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return undefined;
  }
  if (
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (!url.host.includes(".") && url.hostname !== "localhost")
  )
    return undefined;
  if (url.protocol === "https:") return `wss://${url.host}`;
  if (url.protocol === "http:" && url.hostname === "localhost") return `ws://${url.host}`;
  return undefined;
}

// A machine's fingerprint, with the id of an environment of it that is not its default one.
const ON = /^#\/on\/([0-9a-f]+(?:@[a-z0-9-]+)?)(\/.*)?$/;

/** `hash`, a place on the page's own machine, as a place on `machine`, or in an environment of one. */
export function at(machine: string, home: string, hash: string): string {
  if (machine === home) return hash;
  const rest = hash.startsWith("#/") ? hash.slice(1) : "/";
  return `#/on/${machine}${rest}`;
}

/** The machine, or the environment of one, the page's address `hash` is on, and the place there. */
export function routed(hash: string, home: string): { machine: string; hash: string } {
  const on = ON.exec(hash);
  if (!on?.[1]) return { machine: home, hash };
  return { machine: on[1], hash: `#${on[2] ?? "/"}` };
}
