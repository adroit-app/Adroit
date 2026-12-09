import { describe, expect, it } from "vitest";
import { apply, copied, type Line, type Update } from "./model.ts";

const line = (row: number, text: string, continued = false, padding = 0): Line => ({
  padding,
  row,
  continued,
  runs: [
    {
      text,
      width: text.length,
      wide: false,
      apart: false,
      style: {
        fg: "#fff",
        bg: "#000",
        bold: false,
        italic: false,
        underline: null,
        underlineColor: "#fff",
        strike: false,
        overline: false,
        blink: false,
      },
    },
  ],
});
const update = (lines: Line[], extra: Partial<Update> = {}): Update => ({
  ready: true,
  rows: 2,
  cols: 8,
  lines,
  cursor: null,
  title: null,
  cwd: null,
  background: "#000",
  mouse: false,
  viewport: { offset: 0, max: 2 },
  ...extra,
});

describe("terminal presentation", () => {
  it("replaces only damaged rows and keeps an uncommitted rehydrate invisible", () => {
    const first = apply(undefined, update([line(0, "before"), line(1, "kept")]));
    expect(first).toBeDefined();
    expect(apply(first, update([], { ready: false }))).toBe(first);
    const next = apply(first, update([line(0, "after")]));
    expect(next?.lines[0]?.runs[0]?.text).toBe("after");
    expect(next?.lines[1]).toBe(first?.lines[1]);
    expect(first?.lines[0]?.runs[0]?.text).toBe("before");
  });

  it("drops rows outside new geometry rather than keeping stale terminal text", () => {
    const first = apply(undefined, update([line(0, "first"), line(1, "last")]));
    const next = apply(first, update([line(0, "small")], { rows: 1, cols: 5 }));
    expect(next?.lines).toHaveLength(1);
    expect(next?.cols).toBe(5);
  });
});

describe("copying native text selections", () => {
  it("joins soft-wrapped rows and trims spaces only at a selected hard line end", () => {
    const rows = [line(0, "alpha   "), line(1, "beta    ", true), line(2, "next    ")];
    expect(copied(rows, { start: { row: 0, offset: 0 }, end: { row: 2, offset: 8 } })).toBe(
      "alpha   beta\nnext",
    );
  });

  it("omits only unused end cells when a wide character moved to the next row", () => {
    const rows = [line(0, "Japanese  ", false, 1), line(1, "日本語   ", true, 3)];
    expect(copied(rows, { start: { row: 0, offset: 0 }, end: { row: 1, offset: 6 } })).toBe(
      "Japanese 日本語",
    );
  });

  it("retains a real space when selection ends before the continuation row", () => {
    const rows = [line(0, "Japanese  ", false, 1), line(1, "日本語   ", true, 3)];
    expect(copied(rows, { start: { row: 0, offset: 0 }, end: { row: 0, offset: 9 } })).toBe(
      "Japanese ",
    );
  });

  it("keeps a selected space at an isolated soft-wrap edge", () => {
    const retained = [line(0, "Japanese  ", false, 1)];
    expect(
      copied(retained, { start: { row: 0, offset: 0 }, end: { row: 0, offset: 9 } }, () => true),
    ).toBe("Japanese ");
  });

  it("preserves an explicitly selected interior space and accepts reverse selection", () => {
    const rows = [line(0, "one two ")];
    expect(copied(rows, { start: { row: 0, offset: 4 }, end: { row: 0, offset: 0 } })).toBe("one ");
  });

  it("uses DOM UTF-16 offsets without treating wide cells or combining marks as bytes", () => {
    const rows = [line(0, "日本🐈e\u0301   ")];
    expect(copied(rows, { start: { row: 0, offset: 1 }, end: { row: 0, offset: 6 } })).toBe(
      "本🐈e\u0301",
    );
  });

  it("retains selected blank lines and never adds an unselected final newline", () => {
    const rows = [line(0, "one "), line(1, "    "), line(2, "two ")];
    expect(copied(rows, { start: { row: 0, offset: 0 }, end: { row: 2, offset: 3 } })).toBe(
      "one\n\ntwo",
    );
  });
});

it("keeps native image pixels through moves and incomplete retransfers, and releases deleted images", () => {
  const texture = { id: 7, width: 2, height: 1, blob: new Blob(["old"], { type: "image/png" }) };
  const first = apply(
    undefined,
    update([], {
      images: {
        retained: [7],
        textures: [texture],
        underBg: [],
        underText: [],
        aboveText: [],
      },
    }),
  );
  expect(first?.images.textures.get(7)).toBe(texture);
  const moved = apply(
    first,
    update([], {
      images: {
        retained: [7],
        textures: [],
        underBg: [],
        underText: [],
        aboveText: [{ image: 7, imageSize: [2, 1], src: [0, 0, 2, 1], dst: [8, 20, 16, 20] }],
      },
    }),
  );
  expect(moved?.images.textures.get(7)).toBe(texture);
  expect(moved?.images.aboveText[0]?.dst).toEqual([8, 20, 16, 20]);
  const replacement = { ...texture, blob: new Blob(["new"], { type: "image/png" }) };
  const replaced = apply(
    moved,
    update([], {
      images: {
        retained: [7],
        textures: [replacement],
        underBg: [],
        underText: [],
        aboveText: [],
      },
    }),
  );
  expect(replaced?.images.textures.get(7)).toBe(replacement);
  expect(first?.images.textures.get(7)).toBe(texture);
  const deleted = apply(
    replaced,
    update([], {
      images: {
        retained: [],
        textures: [],
        underBg: [],
        underText: [],
        aboveText: [],
      },
    }),
  );
  expect(deleted?.images.textures.size).toBe(0);
});
