import { describe, expect, it } from "vitest";

import { findFiles } from "./find.ts";

describe("finding a file", () => {
  const files = [
    "README.md",
    "docs/readme-old.md",
    "crates/server/src/serve.rs",
    "crates/server/tests/serve.rs",
    "packages/web/src/serve-worker.ts",
  ];

  it("finds nothing until something is typed", () => {
    expect(findFiles(files, "  ")).toEqual({ found: [], more: 0 });
  });

  it("finds the files holding every word typed, those whose name holds the last first", () => {
    expect(findFiles(files, "readme").found).toEqual(["README.md", "docs/readme-old.md"]);
    expect(findFiles(files, "server serve").found).toEqual([
      "crates/server/src/serve.rs",
      "crates/server/tests/serve.rs",
    ]);
    expect(findFiles(files, "web serve").found).toEqual(["packages/web/src/serve-worker.ts"]);
  });

  it("puts the shorter path first among names that match alike", () => {
    expect(findFiles(["a/b/c/x.rs", "a/x.rs"], "x").found).toEqual(["a/x.rs", "a/b/c/x.rs"]);
  });

  it("stops at a screenful, saying how many more there are", () => {
    const many = Array.from({ length: 60 }, (_, n) => `f${n}.ts`);
    const found = findFiles(many, "f");
    expect(found.found).toHaveLength(50);
    expect(found.more).toBe(10);
  });
});
