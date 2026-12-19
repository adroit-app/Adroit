import { describe, expect, it } from "vitest";
import { KnownOptions } from "./known-options.ts";

const model = (currentValue: string) => ({
  configId: "model",
  name: "Model",
  type: "select",
  currentValue,
  options: [{ value: currentValue, name: currentValue }],
});
const snapshot = (value: string) => ({ configOptions: [model(value)] });

function storage() {
  const held = new Map<string, string>();
  return {
    held,
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  };
}

describe("KnownOptions", () => {
  it("gives what an agent last offered in a folder, also after the window is opened again", () => {
    const kept = storage();
    const known = new KnownOptions(kept);
    expect(known.get("m", "claude", "/a")).toEqual([]);
    known.put("m", "claude", "/a", snapshot("small"));
    known.put("m", "claude", "/b", snapshot("large"));
    known.put("m", "claude", "/a", snapshot("medium"));
    expect(new KnownOptions(kept).get("m", "claude", "/a")).toEqual([model("medium")]);
    expect(new KnownOptions(kept).get("m", "claude", "/b")).toEqual([model("large")]);
  });

  it("gives what the agent offered last elsewhere for a folder it was not asked in", () => {
    const known = new KnownOptions(storage());
    known.put("m", "claude", "/a", snapshot("small"));
    known.put("m", "claude", "/b", snapshot("large"));
    expect(known.get("m", "claude", "/new")).toEqual([model("large")]);
  });

  it("keeps machines and agents apart", () => {
    const known = new KnownOptions(storage());
    known.put("m", "claude", "/a", snapshot("small"));
    expect(known.get("m", "codex", "/a")).toEqual([]);
    expect(known.get("other", "claude", "/a")).toEqual([]);
  });

  it("gives nothing again once the agent offers nothing there", () => {
    const known = new KnownOptions(storage());
    known.put("m", "claude", "/a", snapshot("small"));
    known.put("m", "claude", "/a", null);
    expect(known.get("m", "claude", "/a")).toEqual([]);
  });

  it("does not grow with every folder", () => {
    const kept = storage();
    const known = new KnownOptions(kept);
    known.put("m", "claude", "/first", snapshot("first"));
    for (let at = 0; at < 50; at++) known.put("m", "claude", `/${at}`, snapshot("later"));
    expect(known.get("m", "claude", "/first")).toEqual([model("later")]);
    expect([...kept.held.values()].join("").length).toBeLessThan(20_000);
  });

  it("works for the window when the browser keeps nothing", () => {
    const known = new KnownOptions({
      getItem: () => "not JSON",
      setItem: () => {
        throw new Error("full");
      },
    });
    expect(known.get("m", "claude", "/a")).toEqual([]);
    known.put("m", "claude", "/a", snapshot("small"));
    expect(known.get("m", "claude", "/a")).toEqual([model("small")]);
  });

  it("prefers what the browser could not store to the older options it holds", () => {
    const kept = storage();
    let full = false;
    const known = new KnownOptions({
      getItem: kept.getItem,
      setItem: (key, value) => {
        if (full) throw new Error("full");
        kept.setItem(key, value);
      },
    });
    known.put("m", "claude", "/a", snapshot("old"));
    full = true;
    known.put("m", "claude", "/a", snapshot("new"));
    expect(known.get("m", "claude", "/a")).toEqual([model("new")]);
    full = false;
    known.put("m", "claude", "/b", snapshot("new"));
    new KnownOptions(kept).put("m", "claude", "/a", snapshot("newest"));
    expect(known.get("m", "claude", "/a")).toEqual([model("newest")]);
  });

  it("ignores stored text of another shape", () => {
    for (const text of ["null", "{}", "[null, 1, {}]", '[{"folder":1,"options":{}}]']) {
      const known = new KnownOptions({ getItem: () => text, setItem: () => {} });
      expect(known.get("m", "claude", "/a")).toEqual([]);
    }
  });
});
