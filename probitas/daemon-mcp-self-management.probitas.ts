import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const agent = fileURLToPath(new URL("./scratch-agent.pl", import.meta.url));
const area = ".content-pane .draft-input";
const key = (id: string) => `.sidebar nav[aria-label="Sessions"] [data-key="session:${id}"]`;
type Record = {
  id: string;
  pid: number;
  cwd: string;
  mcp_secret?: string;
  stopped: boolean;
  released: boolean;
};
type Reply = {
  id: number;
  result?: {
    isError?: boolean;
    content?: { text: string }[];
    tools?: { name: string }[];
    protocolVersion?: string;
  };
  error?: { code: number; message: string };
};
async function record(d: DaemonCase, id: string): Promise<Record> {
  return JSON.parse(await readFile(join(d.state, "sessions", `${id}.json`), "utf8"));
}
async function label(d: DaemonCase, id: string) {
  return JSON.parse(await readFile(join(d.state, "sessions", `${id}.name.json`), "utf8")) as {
    title: string;
    manual: boolean;
  };
}
async function session(d: DaemonCase, prompt: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.evaluate((cwd) => {
    location.hash = `#/new/${encodeURIComponent(cwd)}`;
  }, d.worktree);
  await b.page.locator(area).waitFor();
  await b.page.locator(area).fill(prompt);
  await b.page
    .locator(".content-pane")
    .getByRole("button", { name: "Start the session", exact: true })
    .click();
  await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
  const id = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
  await d.until(async () => Boolean((await record(d, id)).mcp_secret));
  await b.page
    .locator(".content-pane adroit-chat")
    .getByText("SCRATCH_REPLY", { exact: true })
    .first()
    .waitFor();
  return id;
}
// The credential stays in this VM process's environment and is never serialized into evidence.
async function mcp(
  d: DaemonCase,
  credential: string,
  method: string,
  params: unknown = {},
): Promise<Reply> {
  const child = spawn(d.binary, ["mcp", "--state", d.state], {
    env: { ...d.env, ADROIT_SESSION_SECRET: credential },
    stdio: "pipe",
  });
  d.children.push(child);
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (value) => {
    stdout += String(value);
  });
  child.stderr.on("data", (value) => {
    stderr += String(value);
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const timeout = setTimeout(() => child.kill("SIGTERM"), 10000);
  const requests = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "owned-probitas-fixture", version: "1" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method, params },
  ]
    .map((value) => JSON.stringify(value))
    .join("\n");
  child.stdin.end(`${requests}\n`);
  const exit = await exited.finally(() => clearTimeout(timeout));
  expect(exit).toBe(0);
  expect(stderr).toBe("");
  const replies = stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line)) as Reply[];
  expect(replies).toHaveLength(2);
  expect(replies[0].result?.protocolVersion).toBe("2025-11-25");
  const reply = replies[1];
  expect(reply.id).toBe(2);
  const b = d.browser as NonNullable<typeof d.browser>;
  const exchanges = (b.evidence.mcpExchanges ?? []) as unknown[];
  b.evidence.mcpExchanges = [...exchanges, { method, params, reply }];
  return reply;
}
const call = (d: DaemonCase, credential: string, name: string, args: unknown, thread?: string) =>
  mcp(d, credential, "tools/call", {
    name,
    arguments: args,
    ...(thread ? { _meta: { threadId: thread } } : {}),
  });
function success(reply: Reply) {
  expect(reply.error).toBeUndefined();
  expect(reply.result?.isError).toBe(false);
  return JSON.parse(reply.result?.content?.[0]?.text ?? "null") as {
    name?: string;
    closing?: boolean;
  };
}
async function clean(d: DaemonCase) {
  expect((d.browser as NonNullable<typeof d.browser>).errors).toHaveLength(0);
  await d[Symbol.asyncDispose]();
  expect(d.evidence.terminalsAfterCleanup).toBe("");
  expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
  expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
}
export default scenario("mcp-own-name-and-close", {
  tags: ["mcp", "sessions", "browser", "daemon"],
  timeout: 180000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-mcp-self-management", {
        agent: {
          name: "mcp-test",
          acpSdk: "5.6.1",
          command: (folder) => ["perl", agent, join(folder, "mcp-agent-events.jsonl")],
        },
        picker: () => ({ roots: [], ghq: false }),
      }),
    { timeout: 90000 },
  )
  .step(
    "Rename only the authenticated real caller, preserve user names, then acknowledge close before releasing its host and revoking its key",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const caller = await session(d, "MCP_CALLER_PROMPT"),
        other = await session(d, "MCP_OTHER_PROMPT");
      const own = await record(d, caller),
        peer = await record(d, other);
      expect(own.pid).not.toBe(process.pid).not.toBe(peer.pid);
      expect(await d.processExists(own.pid)).toBe(true);
      const credential = own.mcp_secret as string;
      expect(typeof credential).toBe("string");
      const peerName = await b.page
        .locator(key(other))
        .first()
        .locator(".list-row-name")
        .textContent();
      const listed = await mcp(d, credential, "tools/list");
      const renamed = await call(d, credential, "rename_session", {
        name: "Agent own 日本語",
        id: other,
      });
      b.evidence.realHosts = {
        caller,
        other,
        callerPid: own.pid,
        otherPid: peer.pid,
        credential: "Read only from this fixture's disposable record; deliberately omitted",
      };
      success(renamed);
      expect(listed.result?.tools?.map((tool) => tool.name)).toEqual([
        "sessions",
        "start_session",
        "send",
        "read_session",
        "rename_session",
        "close_session",
        "stop_session",
      ]);
      await d.until(async () => (await label(d, caller)).title === "Agent own 日本語");
      expect(await label(d, caller)).toHaveProperty("manual", false);
      expect(await b.page.locator(key(other)).first().locator(".list-row-name").textContent()).toBe(
        peerName,
      );
      expect(
        success(await call(d, credential, "rename_session", { name: "Agent revised goal" })).name,
      ).toBe("Agent revised goal");
      for (const invalid of [" \t ", "two\nlines"]) {
        const refused = await call(d, credential, "rename_session", { name: invalid });
        expect(refused.result?.isError).toBe(true);
        expect((await label(d, caller)).title).toBe("Agent revised goal");
      }
      const childRename = await call(
        d,
        credential,
        "rename_session",
        { name: "Child must not rename parent" },
        "owned-child-thread",
      );
      const childClose = await call(d, credential, "close_session", {}, "owned-child-thread");
      expect(childRename.result?.isError).toBe(true);
      expect(childClose.result?.isError).toBe(true);
      expect(await d.processExists(own.pid)).toBe(true);
      await b.page.locator(key(caller)).first().click();
      await b.page.waitForURL((url) => url.hash === `#/session/${caller}`);
      const callerTab = b.page
        .locator(".content-pane .session-tab")
        .filter({ hasText: "Agent revised goal" });
      await callerTab.waitFor();
      await callerTab.dblclick();
      const name = b.page.locator('.content-pane input[aria-label="Session name"]');
      await name.fill("User kept this name 日本語");
      await name.press("Enter");
      await d.until(async () => (await label(d, caller)).manual);
      const blocked = await call(d, credential, "rename_session", {
        name: "Agent must keep user name",
      });
      expect(blocked.result?.isError).toBe(true);
      expect(await label(d, caller))
        .toHaveProperty("title", "User kept this name 日本語")
        .toHaveProperty("manual", true);
      await b.page
        .locator(".content-pane .session-tab")
        .filter({ hasText: "User kept this name 日本語" })
        .waitFor();
      await d.capture("daemon-mcp-user-name-protected");
      const logPath = join(d.state, "sessions", `${caller}.jsonl`);
      const before = await readFile(logPath, "utf8");
      expect(before.includes("MCP_CALLER_PROMPT") && before.includes("SCRATCH_REPLY")).toBe(true);
      const closed = await call(d, credential, "close_session", { id: other });
      expect(success(closed).closing).toBe(true);
      const aliveAfterAnswer = await d.processExists(own.pid);
      expect(aliveAfterAnswer).toBe(true);
      expect(await d.processExists(peer.pid)).toBe(true);
      await d.until(async () => {
        const current = await record(d, caller);
        return (
          !current.released &&
          current.stopped &&
          !current.mcp_secret &&
          !(await d.processExists(own.pid))
        );
      });
      const released = await record(d, caller);
      const denied = await call(d, credential, "rename_session", {
        name: "Revoked key cannot rename",
      });
      expect(denied.error?.code).toBe(-32000);
      expect((await label(d, caller)).title).toBe("User kept this name 日本語");
      const after = await readFile(logPath, "utf8");
      expect(after.startsWith(before)).toBe(true);
      expect(await d.processExists(peer.pid)).toBe(true);
      const peerList = await call(d, peer.mcp_secret as string, "sessions", {});
      expect(peerList.result?.isError).toBe(false);
      const sessions = JSON.parse(peerList.result?.content?.[0]?.text ?? "[]") as {
        id: string;
        state: string;
        title?: string;
      }[];
      expect(sessions.find((session) => session.id === caller))
        .toHaveProperty("state", "stopped")
        .toHaveProperty("title", "User kept this name 日本語");
      b.evidence.close = {
        aliveAfterAnswer,
        released: released.released,
        stopped: released.stopped,
        credentialCleared: !released.mcp_secret,
        callerHostGone: !(await d.processExists(own.pid)),
        otherHostAlive: await d.processExists(peer.pid),
        logRetained: after.startsWith(before),
        logBytes: after.length,
        label: await label(d, caller),
        revokedResponse: denied,
      };
      await b.page.reload();
      await b.page
        .locator(".content-pane adroit-chat")
        .getByText("SCRATCH_REPLY", { exact: true })
        .first()
        .waitFor();
      await b.page
        .locator(".content-pane .session-tab")
        .filter({ hasText: "User kept this name 日本語" })
        .waitFor();
      await d.capture("daemon-mcp-closed-conversation-retained");
      expect(JSON.stringify(b.evidence).includes(credential)).toBe(false);
      await clean(d);
    },
  )
  .build();
