import { expect, it } from "vitest";
import { keepLanguages, keptLanguages } from "./editor-languages.ts";

function storage(text?: string) {
  let kept = text ?? null;
  return {
    getItem: () => kept,
    setItem: (_: string, value: string) => {
      kept = value;
    },
  };
}

it("has no language until one is added", () => {
  expect(keptLanguages(storage())).toEqual([]);
});

it("keeps what was added, and what was taken away again", () => {
  const kept = storage();
  keepLanguages(kept, ["css", "typescript"]);
  expect(keptLanguages(kept)).toEqual(["typescript", "css"]);
  keepLanguages(kept, ["css"]);
  expect(keptLanguages(kept)).toEqual(["css"]);
});

it("leaves out a language it does not know, and what cannot be read", () => {
  expect(keptLanguages(storage('["json", "cobol"]'))).toEqual(["json"]);
  expect(keptLanguages(storage("{"))).toEqual([]);
  expect(keptLanguages(storage("null"))).toEqual([]);
});
