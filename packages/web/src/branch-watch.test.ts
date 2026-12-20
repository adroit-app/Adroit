import { expect, it, vi } from "vitest";
import { BranchWatch, linesOf } from "./branch-watch.ts";
import type { Look, Shown, Sight, Work, WorkWatch } from "./work.ts";

function machine() {
  const looks: (Look | undefined)[] = [];
  let seen: (work: Work) => void = () => {};
  const watch: WorkWatch = {
    look: (part: Partial<Sight>) => void looks.push(part.repository?.look),
    watch: (told) => {
      seen = told;
      return () => {};
    },
    close() {},
    ended: new Promise(() => {}),
  };
  const tell = (shown: Shown, look: Look = { at: "branch" }) =>
    seen({ folders: new Map(), repository: { path: "/w/sub", look, root: "/w", shown } });
  return { looks, watch, tell };
}

const files = [
  { status: "M", path: "a.ts", lines: { added: 3, removed: 1 } },
  { status: "M", path: "i.png" },
  { status: "??", path: "b.ts", lines: { added: 2, removed: 0 } },
];

it("looks once for all that show it, and no more once none does", () => {
  const { looks, watch } = machine();
  const open = vi.fn(() => watch);
  const branch = new BranchWatch(open, "/w/sub");
  const one = branch.hold();
  const other = branch.hold();
  one();
  one();
  expect(looks).toEqual([{ at: "branch" }]);
  other();
  expect(looks).toEqual([{ at: "branch" }, undefined]);
  branch.hold();
  expect(looks).toHaveLength(3);
  expect(open).toHaveBeenCalledTimes(1);
});

it("tells the branch as read, when it changed, and none outside a repository", () => {
  const { watch, tell } = machine();
  const branch = new BranchWatch(() => watch, "/w/sub");
  const seen = vi.fn();
  branch.subscribe(seen);
  branch.hold();
  tell({ state: "files", changes: [] }, { at: "files" });
  expect(branch.told).toBeNull();
  tell({ state: "branch", names: ["fix"], files });
  tell({ state: "branch", names: ["fix"], files });
  expect(branch.told).toEqual({ names: ["fix"], files, truncated: false, root: "/w" });
  expect(seen).toHaveBeenCalledTimes(1);
  tell({ state: "none" });
  expect(branch.told).toBeNull();
});

it("sums the lines that could be counted", () => {
  expect(linesOf(files)).toEqual({ added: 5, removed: 1 });
});
