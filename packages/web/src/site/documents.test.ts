import { expect, test } from "vitest";
import { goingOn, passedOn, reachingPorts, started } from "./documents.ts";

const starting = { cookies: 'a="<1>"' };

test("Adroit's script comes before any of the page's, after its doctype", () => {
  const given = started("<!-- a --><!DOCTYPE html><html><script>1</script>", starting);
  expect(given).toMatch(/^<!-- a --><!DOCTYPE html><script src="\/\.adroit\/shim\.js"/);
  expect(given).toMatch(/<\/script><html><script>1<\/script>$/);
  expect(started("plain", starting)).toMatch(/^<script .*plain$/s);
});

test("what the script is given cannot end its element", () => {
  const given = started("", starting);
  expect(given.match(/</g)).toHaveLength(2);
});

test("headers that keep a page out of a frame, or hold it to its own origin, are left out", () => {
  const kept: [string, string] = ["content-language", "en"];
  const given = passedOn([
    ["X-Frame-Options", "DENY"],
    ["content-security-policy", "frame-ancestors 'none'"],
    ["strict-transport-security", "max-age=1"],
    ["cross-origin-opener-policy", "same-origin"],
    ["set-cookie", "a=1"],
    kept,
  ]);
  expect(given).toEqual([kept]);
});

test("what a page names at another port is named where that port is here", () => {
  const given = reachingPorts(
    `<script src="http://localhost:5173/a.js"></script><a href='https://example.com/'>`,
    "m",
  );
  expect(given).toBe(
    `<script src="adroit-site://localhost.5173.m/a.js"></script><a href='https://example.com/'>`,
  );
});

test("a redirect's address is written so that it stays an address", () => {
  const given = goingOn('/a"><script>alert(1)</script>', { cookies: "" });
  expect(given).not.toContain("<script>alert");
});

test("in a browser other ports are at paths of the frame's, for what the page loads alone", () => {
  const given = reachingPorts(
    `<script src="http://localhost:5173/a.js"></script><a href="http://localhost:5173/">`,
  );
  expect(given).toBe(
    `<script src="/.adroit/at/localhost:5173/a.js"></script><a href="http://localhost:5173/">`,
  );
});
