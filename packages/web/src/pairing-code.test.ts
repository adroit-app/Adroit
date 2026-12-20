import { describe, expect, it } from "vitest";
import { caretIn, codeShown, isWhole } from "./pairing-code.ts";

describe("codeShown", () => {
  it("groups the digits as the device shows them, however they were typed", () => {
    for (const typed of ["123456", "123-456", "123 456", " 123-456\n", "１２３４５６"])
      expect(codeShown(typed)).toBe("123-456");
  });

  it("shows no hyphen before the second group is begun", () => {
    expect(["1", "123", "1234"].map(codeShown)).toEqual(["1", "123", "123-4"]);
  });

  it("takes nothing but digits, and no more than a code has", () => {
    expect(codeShown("ab12c")).toBe("12");
    expect(codeShown("12345678")).toBe("123-456");
  });
});

describe("isWhole", () => {
  it("is so of six digits alone", () => {
    expect(["", "123-45", "123-456"].map(isWhole)).toEqual([false, false, true]);
  });
});

describe("caretIn", () => {
  it("stays after the digit just typed, past the hyphen it brought", () => {
    expect(caretIn("123-4", "1234", 4)).toBe(5);
  });

  it("stays where a digit in the middle was typed or deleted", () => {
    expect(caretIn("193-456", "19-3456", 2)).toBe(2);
    expect(caretIn("124-56", "12-456", 2)).toBe(2);
  });
});
