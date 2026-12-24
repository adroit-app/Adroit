import { describe, expect, it } from "vitest";
import { Visits } from "./visits.ts";

function storage(held: Record<string, string> = {}) {
  return {
    getItem: (key: string) => held[key] ?? null,
    setItem: (key: string, value: string) => {
      held[key] = value;
    },
    removeItem: (key: string) => {
      delete held[key];
    },
  };
}

describe("what a window showed", () => {
  it("is told the latest first, each once", () => {
    const visits = new Visits(storage());
    for (const one of ["a", "b", "a", "c"]) visits.add(one);
    expect(visits.latest).toEqual(["c", "a", "b"]);
  });

  it("is known to a window opened later, without mixing into one already open", () => {
    const shared = storage();
    const first = new Visits(shared);
    first.add("a");
    const second = new Visits(shared);
    second.add("b");
    first.add("c");
    expect(first.latest).toEqual(["c", "a"]);
    expect(new Visits(shared).latest).toEqual(["c", "b", "a"]);
  });

  it("keeps a bounded number, and starts afresh from what does not read", () => {
    const visits = new Visits(storage({ "adroit.visits": "{" }));
    expect(visits.latest).toEqual([]);
    for (let n = 0; n < 250; n++) visits.add(String(n));
    expect(visits.latest).toHaveLength(200);
    expect(visits.latest[0]).toBe("249");
  });
});
