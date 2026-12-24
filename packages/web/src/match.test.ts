import { describe, expect, it } from "vitest";
import { folded, matchWords, startOf, type Target, wordsOf } from "./match.ts";

const target = (name: string, path = "", also: string[] = []): Target => ({
  name: folded(name),
  path: folded(path),
  also: also.map(folded),
});
/** The names among `targets` that match, the best first. */
const ranked = (query: string, ...targets: Target[]) =>
  targets
    .flatMap((one) => {
      const found = matchWords(wordsOf(query), one);
      return found ? [{ name: one.name.text, cost: found.cost }] : [];
    })
    .sort((a, b) => a.cost - b.cost)
    .map(({ name }) => name);
const marked = (query: string, one: Target) => {
  const found = matchWords(wordsOf(query), one);
  return {
    name: found?.name.map(([from, to]) => one.name.text.slice(from, to)),
    path: found?.path.map(([from, to]) => one.path.text.slice(from, to)),
  };
};

describe("matching what is typed", () => {
  it("ranks a whole name, its start, a word's start, its inside, initials, then the path alone", () => {
    expect(
      ranked(
        "arto",
        target("site", "/ghq/arto/site"),
        target("a-red-tiny-owl"),
        target("cartoon"),
        target("the arto reader"),
        target("arto-android"),
        target("arto"),
      ),
    ).toEqual(["arto", "arto-android", "the arto reader", "cartoon", "a-red-tiny-owl", "site"]);
  });

  it("finds nothing in letters scattered through a name or a path", () => {
    expect(
      ranked(
        "arto",
        target("adroit-app organization", "/ghq/github.com/adroit-app/Adroit"),
        target("Calendrop", "/ghq/github.com/calendrop-app/Calendrop"),
      ),
    ).toEqual([]);
    expect(ranked("new term", target("homebrew-tap", "/ghq/calendrop-app/homebrew-tap"))).toEqual(
      [],
    );
  });

  it("takes every word typed, each wherever it is, in any order", () => {
    const logo = target("新ロゴに更新", "/ghq/adroit-app/adroit-brand");
    expect(ranked("adroit ロゴ", logo)).toHaveLength(1);
    expect(ranked("ロゴ adroit", logo)).toHaveLength(1);
    expect(ranked("ロゴ missing", logo)).toEqual([]);
  });

  it("puts a name typed with its spaces ahead of its words apart", () => {
    expect(ranked("new session", target("session of new"), target("New session"))).toEqual([
      "New session",
      "session of new",
    ]);
  });

  it("reads initials of consecutive words, camel case and scripts included", () => {
    expect(ranked("ac", target("adroit-chat"))).toHaveLength(1);
    expect(ranked("pd", target("pickerDialog.ts"))).toHaveLength(1);
    expect(ranked("at", target("adroit-big-tools"))).toEqual([]);
  });

  it("reads a single letter in names and never as initials", () => {
    expect(ranked("z", target("adroit"), target("zed"))).toEqual(["zed"]);
  });

  it("matches the ends of a path as it is written", () => {
    expect(
      ranked("src/picker", target("picker.ts", "packages/web/src/picker.ts"), target("picker.ts")),
    ).toHaveLength(1);
  });

  it("matches other names a thing has by their start alone", () => {
    const session = target("Fix the login", "/repo", ["a7x9", "claude"]);
    expect(ranked("a7x", session)).toHaveLength(1);
    expect(ranked("claude", session)).toHaveLength(1);
    expect(ranked("7x9", session)).toEqual([]);
  });

  it("matches in any case and width, and marks the characters as they were written", () => {
    expect(marked("ＡＤＲ", target("Next Adroit"))).toEqual({ name: ["Adr"], path: [] });
    expect(marked("ﾛｺﾞ", target("新ロゴに更新"))).toEqual({ name: ["ロゴ"], path: [] });
  });

  it("finds composed text in a name kept decomposed, as macOS keeps files", () => {
    const decomposed = "ガイド.md".normalize("NFD");
    expect(marked("ガイド", target(decomposed)).name).toEqual(["ガイド".normalize("NFD")]);
  });

  it("marks a word where it counted: in the path only when the name does not hold it", () => {
    expect(marked("chat adroit", target("chat", "/ghq/adroit-app/chat"))).toEqual({
      name: ["chat"],
      path: ["adroit"],
    });
    expect(marked("ac", target("adroit-chat")).name).toEqual(["a", "c"]);
  });

  it("marks what a word is in the name also where another name holds it better", () => {
    const action = target("Close the pane", "", ["pane.close", "pane"]);
    expect(marked("pane", action).name).toEqual(["pane"]);
    expect(startOf(["cla", "claude"], "Claude")).toEqual([[0, 6]]);
    expect(startOf(["laude"], "claude")).toEqual([]);
  });

  it("matches everything when nothing is typed", () => {
    expect(matchWords(wordsOf("  "), target("anything"))).toEqual({ cost: 0, name: [], path: [] });
  });
});
