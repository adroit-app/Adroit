import { describe, expect, test } from "vitest";
import { machineText, type TextReply, type TextRequest } from "./machine-text.ts";

function machine(...replies: TextReply[]) {
  const asked: TextRequest[] = [];
  const files = machineText(async (request) => {
    asked.push(request);
    return replies.shift() ?? { op: "refused", reason: "nothing more" };
  });
  return { asked, files };
}

describe("a machine's text files", () => {
  test("a write goes over the version the text was read as, then over its own", async () => {
    const { asked, files } = machine(
      { op: "text", text: "one", version: "v1" },
      { op: "written", version: "v2" },
      { op: "written", version: "v3" },
    );
    expect(await files.read("/w/a")).toBe("one");
    expect(await files.write("/w/a", "two", "one")).toEqual({ op: "saved" });
    await files.write("/w/a", "three", "two");
    expect(asked.slice(1).map((one) => "over" in one && one.over)).toEqual([
      { is: "version", version: "v1" },
      { is: "version", version: "v2" },
    ]);
  });

  test("a new file goes over nothing, and one kept over a change goes over anything", async () => {
    const { asked, files } = machine({ op: "written", version: "v1" }, { op: "changed" });
    await files.write("/w/new", "text", null);
    expect(await files.write("/w/a", "mine", undefined)).toEqual({ op: "changed" });
    expect(asked.map((one) => "over" in one && one.over)).toEqual([
      { is: "nothing" },
      { is: "any" },
    ]);
  });

  test("what cannot be read says why", async () => {
    const { files } = machine({ op: "refused", reason: "/w/a.png is not text" });
    await expect(files.read("/w/a.png")).rejects.toThrow("/w/a.png is not text");
  });
});
