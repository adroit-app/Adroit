import { expect, test } from "vitest";
import { Cookies } from "./cookies.ts";

const AT = "http://localhost:3000/app/page";

test("a cookie goes back to every port of the host that set it, and to no other host", () => {
  const cookies = new Cookies();
  cookies.set("a=1; Path=/", AT);
  expect(cookies.sent("http://localhost:4000/")).toBe("a=1");
  expect(cookies.sent("http://127.0.0.1:3000/")).toBe("");
});

test("a cookie with no path is for the folder of what set it", () => {
  const cookies = new Cookies();
  cookies.set("a=1", AT);
  expect(cookies.sent("http://localhost:3000/app/other")).toBe("a=1");
  expect(cookies.sent("http://localhost:3000/apple")).toBe("");
});

test("a script neither sees nor overwrites a cookie kept from scripts", () => {
  const cookies = new Cookies();
  cookies.set("session=secret; Path=/; HttpOnly", AT);
  cookies.set("session=mine; Path=/", AT, true);
  cookies.set("other=1; Path=/; HttpOnly", AT, true);
  expect(cookies.seen(AT)).toBe("");
  expect(cookies.sent(AT)).toBe("session=secret");
});

test("a cookie ends when its time has come, or at once when set to have passed", () => {
  let now = 0;
  const cookies = new Cookies(() => now);
  cookies.set("short=1; Path=/; Max-Age=10", AT);
  cookies.set("gone=1; Path=/", AT);
  cookies.set("gone=; Path=/; Max-Age=0", AT);
  expect(cookies.sent(AT)).toBe("short=1");
  now = 10_000;
  expect(cookies.sent(AT)).toBe("");
});
