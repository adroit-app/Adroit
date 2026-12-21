import { expect, it } from "vitest";
import {
  addable,
  distinctNames,
  environmentKey,
  forgetGone,
  hideEnvironment,
  idFor,
  keepTold,
  listedHere,
  loadHidden,
  machineOf,
  named,
  nameHere,
  showEnvironment,
  toldLast,
} from "./environments.ts";
import { at, routed } from "./machines.ts";

const MAC = "a".repeat(64);
const BOX = "b".repeat(64);

function memory() {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
}

const told = [
  { id: "default", name: "Default" },
  { id: "work", name: "Work" },
];

it("keeps the default environment's address, and addresses another under its id", () => {
  expect(at(environmentKey(MAC, "default"), MAC, "#/session/s1")).toBe("#/session/s1");

  const work = environmentKey(MAC, "work");
  const address = at(work, MAC, "#/session/s1");
  expect(address).toContain("work");
  expect(routed(address, MAC)).toEqual({ machine: work, hash: "#/session/s1" });
  expect(machineOf(work)).toBe(MAC);
  expect(machineOf(environmentKey(BOX, "default"))).toBe(BOX);
});

it("lists an environment under its machine's name alone while it is the only one", () => {
  expect(listedHere(memory(), MAC, "studio", told.slice(0, 1))).toEqual([
    { id: "default", key: MAC, name: "studio", title: "studio" },
  ]);
});

it("lists several under their own names and their machine's, the default one first", () => {
  expect(listedHere(memory(), MAC, "studio", [...told].reverse())).toEqual([
    { id: "default", key: MAC, name: "Default", machine: "studio", title: "Default · studio" },
    {
      id: "work",
      key: environmentKey(MAC, "work"),
      name: "Work",
      machine: "studio",
      title: "Work · studio",
    },
  ]);
});

it("calls an environment what this browser named it, whatever the machine offers", () => {
  const storage = memory();
  nameHere(storage, MAC, "work", "Office");
  expect(named(storage, MAC, { id: "work", name: "Work" })).toBe("Office");
  expect(named(storage, BOX, { id: "work", name: "Work" })).toBe("Work");
});

it("hides an environment from this browser alone until it is shown again", () => {
  const storage = memory();
  hideEnvironment(storage, { server: MAC, id: "work", name: "Work", machine: "studio" });
  expect(listedHere(storage, MAC, "studio", told).map((one) => one.id)).toEqual(["default"]);
  expect(listedHere(storage, BOX, "box", told).map((one) => one.id)).toEqual(["default", "work"]);
  expect(loadHidden(storage)).toEqual([
    { server: MAC, id: "work", name: "Work", machine: "studio" },
  ]);

  showEnvironment(storage, MAC, "work");
  expect(listedHere(storage, MAC, "studio", told).map((one) => one.id)).toEqual([
    "default",
    "work",
  ]);
});

it("always lists the default environment", () => {
  const storage = memory();
  hideEnvironment(storage, { server: MAC, id: "default", name: "Default", machine: "studio" });
  expect(listedHere(storage, MAC, "studio", told).map((one) => one.id)).toEqual([
    "default",
    "work",
  ]);
});

it("keeps nothing of an environment deleted, so one added under its id again is new", () => {
  const storage = memory();
  for (const server of [MAC, BOX]) {
    hideEnvironment(storage, { server, id: "work", name: "Work", machine: "m" });
    nameHere(storage, server, "work", "Office");
  }
  forgetGone(storage, MAC, told.slice(0, 1));
  expect(listedHere(storage, MAC, "studio", told).map((one) => one.name)).toEqual([
    "Default",
    "Work",
  ]);
  expect(loadHidden(storage).map((one) => one.server)).toEqual([BOX]);
  expect(named(storage, BOX, { id: "work", name: "Work" })).toBe("Office");
});

it("remembers what each machine told last, so its places open before it links", () => {
  const storage = memory();
  expect(toldLast(storage, MAC).map((one) => one.id)).toEqual(["default"]);
  keepTold(storage, MAC, told);
  expect(toldLast(storage, MAC)).toEqual(told);
  expect(toldLast(storage, BOX).map((one) => one.id)).toEqual(["default"]);
});

it("reads what does not parse as nothing kept", () => {
  const storage = memory();
  for (const key of ["told", "names", "hidden"]) storage.setItem(`adroit.environments.${key}`, "{");
  expect(toldLast(storage, MAC).map((one) => one.id)).toEqual(["default"]);
  expect(loadHidden(storage)).toEqual([]);
  expect(named(storage, MAC, { id: "work", name: "Work" })).toBe("Work");
});

it("offers an id made of a name, where the name has letters an id may hold", () => {
  expect(idFor("Work")).toBe("work");
  expect(idFor("  Client Two! ")).toBe("client-two");
  expect(idFor("A very long environment name")).toBe("a-very-long-envi");
  expect(idFor("a-very-long-env name")).toBe("a-very-long-env");
  expect(idFor("仕事")).toBe("");
});

it("says why an id cannot be added", () => {
  expect(addable("work", ["default"])).toBeUndefined();
  expect(addable("work", ["default", "work"])).toContain("already");
  for (const id of ["", "Work", "a b", "a".repeat(17)])
    expect(addable(id, [])).toContain("lower-case");
});

it("tells environments called alike apart by their ids, and leaves the others as named", () => {
  expect(
    distinctNames([
      { id: "work", name: "Work" },
      { id: "client", name: "Work" },
      { id: "home", name: "Home" },
    ]),
  ).toEqual(["Work (work)", "Work (client)", "Home"]);
});

it("tells every environment apart by its id where a name is what another is called with its id", () => {
  expect(
    distinctNames([
      { id: "work", name: "Work" },
      { id: "client", name: "Work" },
      { id: "home", name: "Work (work)" },
    ]),
  ).toEqual(["Work (work)", "Work (client)", "Work (work) (home)"]);
});
