import { describe, expect, it } from "vitest";
import { windowMenu } from "./window-menu.ts";

const run = () => {};
const labels = (menu: ReturnType<typeof windowMenu>) =>
  menu.map((one) => `${one.apart ? "| " : ""}${one.label}${one.keys ? ` [${one.keys}]` : ""}`);

describe("windowMenu", () => {
  it("lists what the view offers, then what any window does, and the view's ending last and apart", () => {
    const menu = windowMenu(
      [
        { label: "Rename", keys: "R", run },
        { label: "Copy name", run },
        { label: "Stop session", keys: "Ctrl+q C", run, last: true },
      ],
      [
        { label: "Split right", keys: "Ctrl+q v", run },
        { label: "Split below", run },
      ],
    );

    expect(labels(menu)).toEqual([
      "Rename [R]",
      "Copy name",
      "| Split right [Ctrl+q v]",
      "Split below",
      "| Stop session [Ctrl+q C]",
    ]);
  });

  it("is only what any window does for a view that offers nothing", () => {
    expect(labels(windowMenu([], [{ label: "Split right", run }]))).toEqual(["Split right"]);
  });
});
