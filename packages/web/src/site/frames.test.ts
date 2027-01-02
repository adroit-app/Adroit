import { expect, test } from "vitest";
import { likelyAsked } from "./frames.ts";

test.each([
  ["the one in use of those at its port", ["5199", "5199 used"], "5199 used"],
  ["those at its port when none is in use", ["5199", "5198"], "5199"],
  ["one at its port rather than one in use at another", ["5199", "5198 used"], "5199"],
  ["the one in use when none is at its port", ["5198", "5198 used"], "5198 used"],
  ["none when none is at its port or in use", ["5198"], undefined],
])("a document is taken to be asked for by %s", (_, names, asks) => {
  const frames = names.map((name) => ({ name, now: `http://localhost:${name.slice(0, 4)}/` }));
  const found = likelyAsked(frames, "http://localhost:5199/file", ({ name }) =>
    name.endsWith("used"),
  );
  expect(found.map(({ name }) => name)).toEqual(asks ? [asks] : []);
});
