import { describe, expect, it } from "vitest";
import { browserReaches, isLocal, pageAddress, pageName, typedPage } from "./page-address.ts";

describe("a page asked for by typing", () => {
  it.each([
    [":5173", "http://localhost:5173/"],
    [":5173/admin?a=1", "http://localhost:5173/admin?a=1"],
    ["localhost:5173", "http://localhost:5173/"],
    [" 127.0.0.1:8000/docs ", "http://127.0.0.1:8000/docs"],
    ["app.localhost:3000", "http://app.localhost:3000/"],
    ["[::1]:3000", "http://[::1]:3000/"],
    ["0.0.0.0:3000", "http://0.0.0.0:3000/"],
    ["https://example.com/a", "https://example.com/a"],
    ["http://localhost:4000", "http://localhost:4000/"],
  ])("reads %s as a page", (typed, url) => expect(typedPage(typed)).toBe(url));

  it.each([
    "",
    "localhost",
    "5173",
    ":99999",
    "localhost:",
    "localhost:abc",
    "github:owner/repo",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://",
    "https://a b",
    "example.com",
  ])("takes %j for something else", (typed) => expect(typedPage(typed)).toBeUndefined());
});

describe("an address typed over a page's", () => {
  it.each([
    ["example.com/a", "https://example.com/a"],
    ["localhost", "http://localhost/"],
    [":3000", "http://localhost:3000/"],
  ])("leads %s to a page", (typed, url) => expect(pageAddress(typed)).toBe(url));

  it.each(["two words", "file:///etc/passwd", "tauri://localhost", "word"])(
    "leads %s nowhere",
    (typed) => expect(pageAddress(typed)).toBeUndefined(),
  );
});

it.each([
  ["http://localhost:5173/", true],
  ["http://app.localhost/", true],
  ["https://127.0.0.2/", true],
  ["http://0.0.0.0:80/", true],
  ["http://[::1]:3000/", true],
  ["https://example.com/", false],
  ["http://localhost.example.com/", false],
  ["ftp://localhost/", false],
  ["nothing", false],
])("tells of %s whether the machine opening it serves it: %s", (url, local) =>
  expect(isLocal(url)).toBe(local),
);

it("names a page with no title by where it is", () => {
  expect(pageName("http://localhost:5173/")).toBe("localhost:5173");
  expect(pageName("https://example.com/docs/a?b=1")).toBe("example.com/docs/a");
});

it.each([
  ["http://localhost:5173/", true, true],
  ["http://localhost:5173/", false, false],
  ["http://127.0.0.1:8000/", false, false],
  ["https://example.com/", false, true],
])("offers the browser %s only where it gets there (on its machine: %s)", (url, here, reaches) =>
  expect(browserReaches(url, here)).toBe(reaches),
);
