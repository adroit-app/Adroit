import { describe, expect, it } from "vitest";
import { clicked, Taken } from "./reactions.ts";

describe("Taken", () => {
  it("gathers the times of each kind, those beside working agents apart, and forgets what it gave", () => {
    const taken = new Taken();
    taken.add("tab.next", false, 8.4, 3.2);
    taken.add("tab.next", false, 9.6, 4);
    taken.add("tab.next", true, 21, 12);
    taken.add("frame", true, 16.7);
    expect(taken.take()).toEqual([
      { what: "tab.next", busy: false, shown: [8, 10], work: [3, 4] },
      { what: "tab.next", busy: true, shown: [21], work: [12] },
      { what: "frame", busy: true, shown: [17] },
    ]);
    expect(taken.take()).toEqual([]);
  });

  it("holds no more than a machine out of reach can leave untold", () => {
    const taken = new Taken();
    for (let i = 0; i < 6000; i++) taken.add("type", false, 5, 2);
    expect(taken.take()[0]?.shown).toHaveLength(5000);
    taken.add("type", false, 5, 2);
    expect(taken.take()[0]?.shown).toHaveLength(1);
  });
});

describe("clicked", () => {
  const inside = (...around: string[]) => ({
    closest: (selector: string) => (around.includes(selector) ? document : null),
  });
  const document = {} as Element;

  it("is named after the innermost part it did something to", () => {
    expect(clicked(inside(".content-tab-close", ".content-tab"))).toBe("tab.close");
    expect(clicked(inside(".sidebar", ".sidebar .list-row.session"))).toBe("session.open");
    expect(clicked(inside(".sidebar"))).toBe("tree.click");
  });

  it("is a click where nothing has a name", () => {
    expect(clicked(inside())).toBe("click");
  });
});
