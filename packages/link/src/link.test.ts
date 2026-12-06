// The browser build of Adroit Link against a real `adroit-next serve`: a page
// pairs while the machine's user types its code, then links over WebSocket.
// Node's own WebSocket stands in for the browser's.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  connect,
  fingerprintOf,
  generateCode,
  generateSecret,
  initSync,
  type Link,
  pair,
} from "./index.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const program = join(root, "target", "debug", "adroit-next");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address ? resolve(address.port) : reject(),
      );
    });
  });
}

/** Resolves with the next line `lines` gives that `matches` accepts. */
function lineMatching(lines: Interface, matches: (line: string) => boolean): Promise<string> {
  return new Promise((resolve) => {
    const take = (line: string) => {
      if (matches(line)) {
        lines.off("line", take);
        resolve(line);
      }
    };
    lines.on("line", take);
  });
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 250; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("timed out");
}

describe("a page linked to a machine", () => {
  const state = join(mkdtempSync(join(tmpdir(), "link-")), "state");
  const children: ChildProcess[] = [];
  let url = "";

  beforeAll(async () => {
    execFileSync("cargo", ["build", "-p", "adroit-next"], { cwd: root, stdio: "ignore" });
    initSync({
      module: readFileSync(join(import.meta.dirname, "..", "wasm", "adroit_link_web_bg.wasm")),
    });
    const port = await freePort();
    url = `ws://127.0.0.1:${port}`;
    children.push(
      spawn(program, [
        "serve",
        "--state",
        state,
        "--no-listen",
        "--listen-web",
        `127.0.0.1:${port}`,
      ]),
    );
    await waitFor(() => {
      try {
        readFileSync(join(state, "server.json"));
        return true;
      } catch {
        return false;
      }
    });
  }, 600_000);

  afterAll(() => {
    for (const child of children) child.kill();
    rmSync(join(state, ".."), { recursive: true, force: true });
  });

  test("pairs with the code its user types on the machine, then links and lists the sessions", async () => {
    const secret = generateSecret();
    const code = generateCode();
    const operator = spawn(program, ["pair", "--state", state]);
    children.push(operator);
    const said = createInterface({ input: operator.stdout });
    await lineMatching(said, (line) => line.includes("open"));

    const paired = pair(url, secret, "browser", code);
    const asked = await lineMatching(said, (line) => line.includes("asks to pair"));
    expect(asked).toContain("browser");
    expect(asked).toContain(fingerprintOf(secret));
    operator.stdin.write(`${code}\n`);
    const server = await paired;

    const known = JSON.parse(readFileSync(join(state, "server.json"), "utf8")) as {
      fingerprint: string;
    };
    expect(server).toBe(known.fingerprint);
    const link = await connect(url, secret, server);
    expect(await link.ask("sessions", { op: "list" })).toEqual({ op: "sessions", sessions: [] });
  }, 30_000);

  test("a key that has not paired is refused", async () => {
    const server = (
      JSON.parse(readFileSync(join(state, "server.json"), "utf8")) as { fingerprint: string }
    ).fingerprint;

    await expect(connect(url, generateSecret(), server)).rejects.toThrow(/paired/);
  }, 30_000);

  /** A link from a key that has just paired, as a link needs one. */
  async function pairedLink(): Promise<Link> {
    const secret = generateSecret();
    const code = generateCode();
    const operator = spawn(program, ["pair", "--state", state]);
    children.push(operator);
    const said = createInterface({ input: operator.stdout });
    await lineMatching(said, (line) => line.includes("open"));
    const paired = pair(url, secret, "browser", code);
    await lineMatching(said, (line) => line.includes("asks to pair"));
    operator.stdin.write(`${code}\n`);
    return await connect(url, secret, await paired);
  }

  test("a stream the machine does not serve is reset", async () => {
    const link = await pairedLink();

    const stream = link.open("nonsense");

    await expect(stream.recv()).rejects.toThrow();
  }, 30_000);

  test("asks more times over one link than it may hold streams open at once", async () => {
    const link = await pairedLink();

    for (let i = 0; i < 100; i++) {
      expect(await link.ask("sessions", { op: "list" })).toEqual({ op: "sessions", sessions: [] });
    }
  }, 30_000);

  test("a stream closed while a receive waits fails the receive", async () => {
    const link = await pairedLink();
    const stream = link.open("sessions");
    const received = stream.recv();

    stream.close();

    await expect(received).rejects.toThrow(/closed/);
  }, 30_000);

  test("a stream or a link closed again is left as it was", async () => {
    const link = await pairedLink();
    const stream = link.open("sessions");

    stream.close();
    link.close();

    expect(() => stream.close()).not.toThrow();
    expect(() => link.close()).not.toThrow();
  }, 30_000);

  test("a link closed while its end is awaited closes, and says so", async () => {
    const link = await pairedLink();
    const closed = link.closed();

    link.close();

    expect(await closed).toMatch(/closed/);
  }, 30_000);
});
