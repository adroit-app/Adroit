import { afterEach, expect, test, vi } from "vitest";
import { findFrames, frameOrigin, type Home } from "./setup.ts";

test("a browser on the machine itself reaches the frames' port by the host it has the page at", () => {
  const served = { port: 7415, address: "https://pages.example.net" };
  expect(frameOrigin("http://localhost:7414/#/", served)).toBe("http://localhost:7415");
  expect(frameOrigin("http://127.0.0.1:7414/", served)).toBe("http://127.0.0.1:7415");
});

test("one elsewhere takes the address the machine names, or else a port of the page's host", () => {
  const page = "https://mac.tail.ts.net/";
  expect(frameOrigin(page, { port: 7415 })).toBe("https://mac.tail.ts.net:8443");
  expect(frameOrigin(page, { port: 7415, address: "https://pages.example.net" })).toBe(
    "https://pages.example.net",
  );
});

test("there are no frames where the machine serves none", () => {
  expect(frameOrigin("http://localhost:7414/", {})).toBeUndefined();
});

const PAGE = "https://mac.tail.ts.net/";
const home = (ask: Home["ask"]): Home => ({ machine: "mac", settings: "#/settings", ask });
/** The origins at which the frames' files answer. */
const answering = (...origins: string[]) =>
  vi.stubGlobal("fetch", async (url: string) => {
    if (origins.includes(new URL(url).origin)) return new Response();
    throw new TypeError("nothing answers");
  });
afterEach(() => vi.unstubAllGlobals());

test("the address is looked at without asking how it came to be", async () => {
  answering("https://mac.tail.ts.net:8443");
  const found = await findFrames(
    PAGE,
    { port: 7415 },
    home(async () => {
      throw new Error("asked");
    }),
  );
  expect(found).toEqual({ base: "https://mac.tail.ts.net:8443" });
});

test("an address set up at another port is found", async () => {
  const address = "https://mac.tail.ts.net:8450";
  answering(address);
  const found = await findFrames(
    PAGE,
    { port: 7415 },
    home(async () => ({ op: "sites_access", on: true, made_here: false, address })),
  );
  expect(found).toEqual({ base: address });
});

test("none answering, what sets them up is told", async () => {
  answering();
  const found = await findFrames(
    PAGE,
    { port: 7415 },
    home(async () => ({ op: "sites_access", on: false, made_here: false })),
  );
  expect("missing" in found).toBe(true);
});
