import { spawn } from "node:child_process";
import { expect } from "@probitas-test/probitas";
import type { DaemonCase } from "./daemon.ts";

export type McpReply = {
  id: number;
  result?: { isError?: boolean; content?: { text: string }[]; protocolVersion?: string };
  error?: { code: number; message: string };
};
export class FilterMcp {
  readonly exchanges: { tool: string; args: unknown; reply: McpReply }[] = [];
  constructor(
    readonly daemon: DaemonCase,
    private readonly credential: string,
  ) {}
  async call(tool: string, args: unknown = {}): Promise<McpReply> {
    const d = this.daemon;
    // This is a fresh disposable session credential, passed only in the VM process environment.
    const child = spawn(d.binary, ["mcp", "--state", d.state], {
      env: { ...d.env, ADROIT_SESSION_SECRET: this.credential },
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
          clientInfo: { name: "owned-filter-fixture", version: "1" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } },
    ]
      .map((request) => JSON.stringify(request))
      .join("\n");
    child.stdin.end(`${requests}\n`);
    const exit = await exited.finally(() => clearTimeout(timeout));
    expect(exit).toBe(0);
    expect(stderr).toBe("");
    const replies = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)) as McpReply[];
    expect(replies).toHaveLength(2);
    expect(replies[0].result?.protocolVersion).toBe("2025-11-25");
    const reply = replies[1];
    expect(reply.id).toBe(2);
    this.exchanges.push({ tool, args, reply });
    return reply;
  }
  async data<T>(tool: string, args: unknown = {}): Promise<T> {
    const reply = await this.call(tool, args);
    expect(reply.error).toBeUndefined();
    expect(reply.result?.isError).toBe(false);
    return JSON.parse(reply.result?.content?.[0]?.text ?? "null") as T;
  }
  assertNoCredentialInEvidence(evidence: unknown) {
    expect(JSON.stringify(evidence).includes(this.credential)).toBe(false);
  }
}
