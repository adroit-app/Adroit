import { expect, it } from "vitest";
import { readTarget } from "./session-reading.ts";
import type { Session } from "./sessions.ts";

it("marks only a rendered conversation in the focused foreground window read", () => {
  const session = { id: "s", completed: 12, unread: true } as Session;
  expect(readTarget(session, true, true, true)).toEqual({ id: "s", through: 12 });
  expect(readTarget(session, false, true, true)).toBeUndefined();
  expect(readTarget(session, true, false, true)).toBeUndefined();
  expect(readTarget(session, true, true, false)).toBeUndefined();
  expect(readTarget({ ...session, unread: false }, true, true, true)).toBeUndefined();
});
