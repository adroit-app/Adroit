import { expect, test } from "vitest";
import { isShown, machineLabel, pathPort, pathUrl, schemeUrl, siteUrl } from "./origins.ts";

const machine = machineLabel("0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF");

test.each([
  "http://localhost:3000/a?b#c",
  "http://127.0.0.1:8080/",
  "http://[::1]:5173/",
  "http://app.localhost:3000/",
])("%s is told back from its origin in the app, with its machine", (url) => {
  const there = schemeUrl(url, machine);
  expect(there).toMatch(/^adroit-site:/);
  expect(siteUrl(there)).toEqual({ url, machine });
});

test("each port and each machine has an origin of its own", () => {
  const host = (url: string, whose: string) => schemeUrl(url, whose).split("/")[2];
  const all = [
    host("http://localhost:1/", machine),
    host("http://localhost:2/", machine),
    host("http://localhost:1/", "other"),
  ];
  expect(new Set(all).size).toBe(3);
});

test("what is not on the machine's loopback keeps its address", () => {
  expect(schemeUrl("https://example.com/", machine)).toBe("https://example.com/");
  expect(siteUrl("https://example.com/")).toBeUndefined();
  expect(siteUrl(`adroit-site://example.com.80.${machine}/`)).toBeUndefined();
});

test.each([
  ["http://localhost:3000/", true],
  ["http://[::]:8000/", true],
  ["https://localhost:3000/", false],
  ["http://example.com/", false],
  ["javascript:parent.alert(1)//http://localhost/", false],
  ["data:text/html,a", false],
  ["about:blank", false],
  ["", false],
])("a frame is led to what a machine serves itself over http alone: %s", (url, led) => {
  expect(isShown(url)).toBe(led);
  if (led) expect(URL.canParse(schemeUrl(url, machine))).toBe(true);
});

test("another port is told back from its path in a browser's frame", () => {
  const url = "http://localhost:4000/a?b#c";
  expect(pathPort(pathUrl(url))).toBe(url);
  expect(pathUrl("https://example.com/")).toBe("https://example.com/");
  expect(pathPort("/a")).toBeUndefined();
  expect(pathPort("/.adroit/at/example.com/")).toBeUndefined();
});
