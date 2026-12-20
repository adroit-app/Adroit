// The machines a story's window lists, in place of real ones.

import type { ListedMachine, MachinesHere } from "../src/machines-here.ts";

export const STUDIO = "a".repeat(64);
export const BUILD = "b".repeat(64);

/** A window that lists two machines, and hears a third on the network. */
export function machinesHere(): MachinesHere {
  const told = new Set<() => void>();
  const listed: ListedMachine[] = [
    {
      server: STUDIO,
      name: "workstation",
      home: true,
      environments: [
        { id: "default", name: "Default", shown: true },
        { id: "work", name: "Work", shown: true },
      ],
    },
    {
      server: BUILD,
      name: "build box",
      home: false,
      address: "192.168.1.20:7413",
      environments: [
        { id: "default", name: "Default", shown: true },
        { id: "nightly", name: "Nightly", shown: false },
      ],
    },
    {
      server: "c".repeat(64),
      name: "travel",
      home: false,
      address: "travel.local",
      unlinked: "it did not answer",
      environments: [{ id: "default", name: "Default", shown: true }],
    },
  ];
  return {
    list: () => listed,
    watch(changed) {
      told.add(changed);
      return () => told.delete(changed);
    },
    nearby: async () => [
      { server: STUDIO, name: "workstation", address: "192.168.1.5:7413" },
      { server: "d".repeat(64), name: "Living room Mac", address: "192.168.1.31:7413" },
    ],
    addMachine: () => {},
    addEnvironment: () => {},
    makeEnvironment: async () => undefined,
    showEnvironment(server, id, shown) {
      for (const machine of listed)
        if (machine.server === server)
          for (const one of machine.environments) if (one.id === id) one.shown = shown;
      for (const changed of told) changed();
    },
    rename: () => {},
    remove: () => {},
  };
}
