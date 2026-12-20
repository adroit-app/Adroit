import { describe, expect, it } from "vitest";
import { hideEnvironment, nameHere } from "./environments.ts";
import { followMachines, heldEnvironments, standingOf, unlisted } from "./machines-here.ts";

const STUDIO = "a".repeat(64);
const BOX = "b".repeat(64);

function memory() {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
}

describe("heldEnvironments", () => {
  it("lists those hidden here too, under the names given here, the default one first", () => {
    const storage = memory();
    hideEnvironment(storage, { server: STUDIO, id: "work", name: "Work", machine: "studio" });
    hideEnvironment(storage, { server: BOX, id: "play", name: "Play", machine: "box" });
    nameHere(storage, STUDIO, "work", "Office");

    expect(
      heldEnvironments(storage, STUDIO, [
        { id: "work", name: "Work" },
        { id: "play", name: "Play", problem: "its settings do not read" },
        { id: "default", name: "Default" },
      ]),
    ).toEqual([
      { id: "default", name: "Default", shown: true },
      { id: "work", name: "Office", shown: false },
      { id: "play", name: "Play", shown: true, problem: "its settings do not read" },
    ]);
  });
});

describe("unlisted", () => {
  it("leaves out the machines listed already, the window's own among them", () => {
    const heard = [
      { server: STUDIO, name: "Studio", address: "192.168.1.5:7413" },
      { server: BOX, name: "Box", address: "192.168.1.6:7413" },
    ];
    expect(unlisted(heard, [{ server: STUDIO }]).map((one) => one.name)).toEqual(["Box"]);
  });
});

describe("standingOf", () => {
  it("says where a machine is and why it is not linked", () => {
    const box = { server: BOX, name: "box", home: false, address: "box.local", environments: [] };
    expect(standingOf(box)).toBe("box.local · Linked");
    expect(standingOf({ ...box, unlinked: "it did not answer" })).toBe(
      "box.local · Not linked: it did not answer",
    );
  });
});

describe("followMachines", () => {
  it("draws what changes while it is shown, and stops listening once it is not", async () => {
    const told = new Set<() => void>();
    const here = {
      name: "box",
      list: () => [{ server: BOX, name: here.name, home: false, environments: [] }],
      watch(changed: () => void) {
        told.add(changed);
        return () => told.delete(changed);
      },
    };
    const tell = () => {
      for (const changed of told) changed();
    };
    const shown = { isConnected: false };
    const drawn: string[] = [];

    followMachines(here, shown, (listed) => void drawn.push(listed.map((one) => one.name).join()));
    shown.isConnected = true;
    await Promise.resolve();
    here.name = "build box";
    tell();
    expect(drawn).toEqual(["box", "build box"]);

    shown.isConnected = false;
    here.name = "other";
    tell();
    expect(drawn).toEqual(["box", "build box"]);
    expect(told.size).toBe(0);
  });

  it("stops listening though nothing changed while it was shown", async () => {
    const told = new Set<() => void>();
    const shown = { isConnected: false };
    followMachines(
      {
        list: () => [],
        watch(changed) {
          told.add(changed);
          return () => told.delete(changed);
        },
      },
      shown,
      () => {},
    );
    shown.isConnected = true;
    await Promise.resolve();
    shown.isConnected = false;
    for (const changed of told) changed();
    expect(told.size).toBe(0);
  });
});
