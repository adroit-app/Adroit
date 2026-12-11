import { describe, expect, it } from "vitest";
import { commandLine, commandWords, envLines, envText } from "./program-text.ts";

describe("commandWords", () => {
  it("splits a command at spaces, keeping what quotes hold together", () => {
    expect(commandWords("fish -l")).toEqual(["fish", "-l"]);
    expect(commandWords(`nvim  --cmd "set rtp+=~/my plug" 'a b'`)).toEqual([
      "nvim",
      "--cmd",
      "set rtp+=~/my plug",
      "a b",
    ]);
    expect(commandWords("   ")).toEqual([]);
  });

  it("is nothing for a quote left open", () => {
    expect(commandWords(`fish "-l`)).toBeUndefined();
  });
});

describe("commandLine", () => {
  it("writes the words back, quoting those with spaces", () => {
    expect(commandLine(["nvim", "--cmd", "set rtp+=~/my plug"])).toBe(
      `nvim --cmd "set rtp+=~/my plug"`,
    );
    expect(commandWords(commandLine(["a b", "c"]))).toEqual(["a b", "c"]);
    const both = ["nvim", "--cmd", `let g:x = "don't"`, "back\\slash", ""];
    expect(commandWords(commandLine(both))).toEqual(both);
  });
});

describe("envLines", () => {
  it("reads one variable a line as NAME=value, skipping blank lines", () => {
    expect(envLines("LANG=C.UTF-8\n\n EDITOR =nvim\nPROMPT=ready> \nPATH=/a=b")).toEqual({
      LANG: "C.UTF-8",
      EDITOR: "nvim",
      PROMPT: "ready> ",
      PATH: "/a=b",
    });
  });

  it("is nothing while a line names no variable", () => {
    expect(envLines("LANG")).toBeUndefined();
    expect(envLines("=x")).toBeUndefined();
  });
});

describe("envText", () => {
  it("writes the variables one a line", () => {
    expect(envText({ LANG: "C.UTF-8", EDITOR: "nvim" })).toBe("LANG=C.UTF-8\nEDITOR=nvim");
  });
});
