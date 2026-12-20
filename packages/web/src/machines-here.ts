// The machines this window lists, with their environments, and those it could
// list, as the Machines settings and the dialogs that add to the tree show
// them.

import type { DeviceStorage } from "./device.ts";
import { DEFAULT, type Environment, loadHidden, named } from "./environments.ts";

/** An environment a listed machine holds, whether this browser lists it or not. */
export interface HeldEnvironment {
  id: string;
  name: string;
  shown: boolean;
  /** Why it cannot be used, while it cannot. */
  problem?: string;
}

export interface ListedMachine {
  /** The fingerprint of the machine's key. */
  server: string;
  name: string;
  /** Whether it is the window's own. */
  home: boolean;
  /** Where it is linked, when it is not the window's own. */
  address?: string;
  /** Why it is not linked, while it is not. */
  unlinked?: string;
  environments: HeldEnvironment[];
}

/** A machine heard on the local network. */
export interface NearbyMachine {
  server: string;
  name: string;
  address: string;
}

export interface MachinesHere {
  list(): ListedMachine[];
  /** Tells each change of what `list` gives, until what it returns is called. */
  watch(changed: () => void): () => void;
  /** The machines heard on the network, where the window can hear any. */
  nearby?(): Promise<NearbyMachine[]>;
  /** Asks for a machine to pair with, or pairs with `found`; `added` once it is listed. */
  addMachine(found?: NearbyMachine, added?: (server: string) => void): void;
  /** Asks for an environment to list or make, on the machine `server` first. */
  addEnvironment(server?: string): void;
  /** Makes an environment on a machine; resolves with why not, if it was refused. */
  makeEnvironment(server: string, id: string, name: string): Promise<string | undefined>;
  /** Lists an environment a machine holds in this browser, or takes it out. */
  showEnvironment(server: string, id: string, shown: boolean): void;
  rename(server: string): void;
  remove(server: string): void;
}

/** Every environment in `told`, the default one first, as this browser names and lists them. */
export function heldEnvironments(
  storage: DeviceStorage,
  server: string,
  told: readonly Environment[],
): HeldEnvironment[] {
  const hidden = new Set(
    loadHidden(storage).flatMap((one) => (one.server === server ? [one.id] : [])),
  );
  return [...told]
    .sort((a, b) => Number(b.id === DEFAULT) - Number(a.id === DEFAULT))
    .map((one) => ({
      id: one.id,
      name: named(storage, server, one),
      shown: one.id === DEFAULT || !hidden.has(one.id),
      ...(one.problem === undefined ? {} : { problem: one.problem }),
    }));
}

/** Those of `heard` the window does not list yet. */
export function unlisted(
  heard: readonly NearbyMachine[],
  listed: readonly { server: string }[],
): NearbyMachine[] {
  return heard.filter((one) => listed.every((machine) => machine.server !== one.server));
}

/** Where `machine` is and whether it is linked, in words. */
export function standingOf(machine: ListedMachine): string {
  const where = machine.home ? "This window's own machine" : (machine.address ?? "");
  const linked = machine.unlinked === undefined ? "Linked" : `Not linked: ${machine.unlinked}`;
  return where === "" ? linked : `${where} · ${linked}`;
}

/** How often the machines heard are read while they are shown. */
const READ_MS = 2000;

/**
 * Draws with `draw` what `here` lists and what is heard beside it, now and
 * each time either changes, for as long as `shown` is in the page: it is put
 * there by the time what called this returns.
 */
export function followMachines(
  here: Pick<MachinesHere, "list" | "watch" | "nearby">,
  shown: Pick<HTMLElement, "isConnected">,
  draw: (listed: ListedMachine[], nearby: NearbyMachine[], problem?: string) => void,
): void {
  let heard: NearbyMachine[] = [];
  let problem: string | undefined;
  let drawn: string | undefined;
  let placed = false;
  const gone = () => placed && !shown.isConnected;
  const update = () => {
    if (gone()) {
      unwatch();
      return;
    }
    const listed = here.list();
    const nearby = unlisted(heard, listed);
    // Drawn only once it changed: a button about to be pressed stays.
    const next = JSON.stringify([listed, nearby, problem]);
    if (next === drawn) return;
    drawn = next;
    draw(listed, nearby, problem);
  };
  const unwatch = here.watch(update);
  update();
  queueMicrotask(() => {
    placed = true;
    update();
  });
  const { nearby } = here;
  if (!nearby) return;
  const read = async () => {
    try {
      heard = await nearby();
      problem = undefined;
    } catch (error) {
      heard = [];
      problem = error instanceof Error ? error.message : String(error);
    }
    update();
    if (!gone()) setTimeout(() => void read(), READ_MS);
  };
  void read();
}
