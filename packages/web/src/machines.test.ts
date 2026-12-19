import { expect, it } from "vitest";
import {
  addMachine,
  at,
  deviceAddress,
  deviceName,
  linkAddress,
  loadMachines,
  loadRemoved,
  removeMachine,
  renameMachine,
  restoreMachine,
  routed,
} from "./machines.ts";

function memory() {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
}

it("keeps the machines added, renamed and removed, in the order added", () => {
  const storage = memory();
  expect(loadMachines(storage)).toEqual([]);
  addMachine(storage, { server: "b".repeat(64), address: "wss://b.example", name: "b" });
  addMachine(storage, { server: "c".repeat(64), address: "wss://c.example", name: "c" });
  renameMachine(storage, "b".repeat(64), "build box");
  expect(loadMachines(storage).map((one) => one.name)).toEqual(["build box", "c"]);
  removeMachine(storage, "b".repeat(64));
  expect(loadMachines(storage).map((one) => one.server)).toEqual(["c".repeat(64)]);
});

it("pairing again with a machine kept moves it to its new address", () => {
  const storage = memory();
  addMachine(storage, { server: "b".repeat(64), address: "wss://old.example", name: "b" });
  addMachine(storage, { server: "b".repeat(64), address: "wss://new.example", name: "b2" });
  expect(loadMachines(storage)).toEqual([
    { server: "b".repeat(64), address: "wss://new.example", name: "b" },
  ]);
});

it("reads a list that does not parse as none", () => {
  const storage = memory();
  storage.setItem("adroit-next.machines", "{");
  expect(loadMachines(storage)).toEqual([]);
});

it("links where the page of an address typed is served, over a WebSocket", () => {
  expect(linkAddress("https://b.tail.ts.net")).toBe("wss://b.tail.ts.net");
  expect(linkAddress("b.tail.ts.net/")).toBe("wss://b.tail.ts.net");
  expect(linkAddress("http://localhost:7414")).toBe("ws://localhost:7414");
  expect(linkAddress("http://b.tail.ts.net")).toBeUndefined();
  expect(linkAddress("not an address")).toBeUndefined();
});

it.each([
  ["studio", "studio", "studio"],
  [" studio.local ", "studio.local", "studio"],
  ["studio.tail.ts.net:9000", "studio.tail.ts.net:9000", "studio"],
  ["studio:80", "studio:80", "studio"],
  ["192.168.1.20", "192.168.1.20", "192.168.1.20"],
  ["192.168.1.20:9000", "192.168.1.20:9000", "192.168.1.20"],
  ["fd00::1", "[fd00::1]", "[fd00::1]"],
  ["[fd00::1]:9000", "[fd00::1]:9000", "[fd00::1]"],
  ["https://studio.tail.ts.net:8443/", "studio.tail.ts.net", "studio"],
])(
  "reaches the machine the desktop app is given as %s at %s, called %s",
  (typed, address, name) => {
    expect(deviceAddress(typed)).toBe(address);
    expect(deviceName(address)).toBe(name);
  },
);

it.each(["", "not an address", "studio/page", "me@studio", "studio:port", "ssh://studio"])(
  "names no machine for the desktop app by %j",
  (typed) => {
    expect(deviceAddress(typed)).toBeUndefined();
  },
);

it("routes the page's own machine as before, and another under its fingerprint", () => {
  const home = "a".repeat(64);
  const other = "b".repeat(64);
  expect(at(home, home, "#/session/s1")).toBe("#/session/s1");
  expect(at(other, home, "#/session/s1")).toBe(`#/on/${other}/session/s1`);
  expect(at(other, home, "")).toBe(`#/on/${other}/`);
  expect(routed("#/session/s1", home)).toEqual({ machine: home, hash: "#/session/s1" });
  expect(routed(`#/on/${other}/new/%2Fwork`, home)).toEqual({
    machine: other,
    hash: "#/new/%2Fwork",
  });
  expect(routed(`#/on/${other}`, home)).toEqual({ machine: other, hash: "#/" });
});

it("keeps a machine removed apart, to list it again as it was", () => {
  const storage = memory();
  const b = { server: "b".repeat(64), address: "wss://b.example", name: "build box" };
  addMachine(storage, b);
  removeMachine(storage, b.server);
  removeMachine(storage, b.server);
  expect(loadRemoved(storage)).toEqual([b]);

  restoreMachine(storage, b.server);
  expect(loadMachines(storage)).toEqual([b]);
  expect(loadRemoved(storage)).toEqual([]);
});

it("forgets a machine removed once it is paired with again", () => {
  const storage = memory();
  const b = { server: "b".repeat(64), address: "wss://b.example", name: "b" };
  addMachine(storage, b);
  removeMachine(storage, b.server);
  addMachine(storage, { ...b, address: "wss://new.example" });
  expect(loadRemoved(storage)).toEqual([]);
});
