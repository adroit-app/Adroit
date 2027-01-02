import { expect, test } from "vitest";
import { Steps } from "./steps.ts";

const [A, B, C] = ["http://localhost:1/a", "http://localhost:1/b", "http://localhost:1/c"];

/** A tab whose page loaded at A, and went on to each of `urls`. */
function at(...urls: string[]): Steps {
  const steps = new Steps();
  steps.ask(A);
  for (const url of [A, ...urls]) {
    steps.came(url, "loads", true);
    steps.came(url, "loads", false);
  }
  return steps;
}

test("a page is gone back from and forward to", () => {
  const steps = at(B);
  expect(steps.step(-1)).toBe(A);
  steps.came(A, "loads", false);
  expect(steps.step(-1)).toBeUndefined();
  expect(steps.step(1)).toBe(B);
});

test("a link to the page before is a step on, not one back", () => {
  const steps = at(B, A);
  expect(steps.step(-1)).toBe(B);
});

test("a page's own step back is one of the tab's", () => {
  const steps = at(B);
  steps.came(A, "steps", false);
  expect(steps.step(1)).toBe(B);
});

test("a page asked for that leads on is not come back to", () => {
  const steps = at();
  steps.ask(B);
  steps.came(C, "loads", true);
  steps.came(C, "loads", false);
  expect(steps.step(-1)).toBe(A);
});

test("a page that leads on before it loaded is not come back to", () => {
  const steps = at();
  steps.came(B, "loads", true);
  steps.came(C, "loads", true);
  steps.came(C, "loads", false);
  expect(steps.step(-1)).toBe(A);
});

test("a script adds a step or changes the one it is at", () => {
  const steps = at();
  steps.came(B, "pushes", false);
  steps.came(C, "replaces", false);
  expect(steps.now).toBe(C);
  expect(steps.step(-1)).toBe(A);
});
