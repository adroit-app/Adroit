import { expect, it } from "vitest";
import { WindowReadings } from "./window-readings.ts";
import type { Session } from "./sessions.ts";

function storage(initial: string | null = null) {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
    },
  };
}
it("restores read positions on reload and lets duplicated tabs read independently", () => {
  const kept = storage();
  const first = new WindowReadings(kept);
  first.mark("s", 7);
  const duplicate = new WindowReadings(storage(kept.getItem()));
  first.mark("s", 11);
  const reloaded = new WindowReadings(kept);
  const completed = { id: "s", completed: 11, unread: true } as Session;
  expect(reloaded.apply(completed).unread).toBe(false);
  expect(duplicate.apply(completed).unread).toBe(true);
  expect(duplicate.through("s")).toBe(7);
});
it("never acknowledges a newer result from a late read and ignores malformed cached values", () => {
  const kept = storage('{"bad":-1,"other":"11"}');
  const readings = new WindowReadings(kept);
  expect(readings.through("bad")).toBe(0);
  readings.mark("s", 11);
  readings.mark("s", 7);
  expect(readings.through("s")).toBe(11);
  expect(readings.apply({ id: "s", completed: 12, unread: true } as Session).unread).toBe(true);
});

it("drops cached positions when the machine no longer keeps those sessions", () => {
  const kept = storage();
  const readings = new WindowReadings(kept);
  readings.mark("kept", 7);
  readings.mark("swept", 9);
  readings.retain(["kept"]);
  const reloaded = new WindowReadings(kept);
  expect(reloaded.through("kept")).toBe(7);
  expect(reloaded.through("swept")).toBe(0);
});
