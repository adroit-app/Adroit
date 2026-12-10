import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
  access,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";
import { FilterMcp } from "./mcp-filter-client.ts";

const execute = promisify(execFile);
const agent = fileURLToPath(new URL("./scratch-agent.pl", import.meta.url));
const config = [
  "--config",
  'user.name="MCP Filter Fixture"',
  "--config",
  'user.email="filters@example.invalid"',
];
const other = (d: DaemonCase) => join(d.folder, "other-repository");
const inside = (d: DaemonCase) => join(d.worktree, "inside");
const neighbor = (d: DaemonCase) => join(d.worktree, "inside-child");
const alias = (d: DaemonCase) => join(d.folder, "inside-alias");
const linked = (d: DaemonCase) => join(d.folder, "linked", "git-linked");
const jjOnly = (d: DaemonCase) => join(d.folder, "jj-only");
type Listed = { id: string; cwd: string; yours: boolean; agent: string; state: string };
const ids = (sessions: Listed[]) => sessions.map((session) => session.id).sort();
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
async function jj(d: DaemonCase, path: string, ...args: string[]) {
  return (await execute("jj", ["-R", path, ...config, ...args], { env: d.env })).stdout.trim();
}
async function repository(d: DaemonCase, path: string, gitOnly: boolean) {
  await execute("jj", [...config, "git", "init", "--colocate", path], { env: d.env });
  await jj(d, path, "describe", "-m", "test: provide native MCP filter repository");
  await writeFile(join(path, "README.md"), "Native MCP repository filter fixture 日本語\n");
  await jj(d, path, "new", "-m", "test: leave the filter source ready");
  await jj(d, path, "bookmark", "create", "main", "-r", "@-");
  if (gitOnly) await rm(join(path, ".jj"), { recursive: true });
}
async function open() {
  return DaemonCase.open("daemon-mcp-filters", {
    extensions: { "adroit.git": true, "adroit.jj": true },
    scratchDir: (folder) => folder,
    picker: () => ({ roots: [], ghq: false }),
    agent: {
      name: "mcp-filter-test",
      acpSdk: "5.6.1",
      command: (folder) => ["perl", agent, join(folder, "filter-agent-events.jsonl")],
    },
    prepare: async (d) => {
      await repository(d, d.worktree, true);
      await repository(d, other(d), false);
      await appendFile(
        join(d.worktree, ".git", "config"),
        `\n[wt]\n\tbasedir = ${JSON.stringify(join(d.folder, "linked"))}\n`,
      );
      await mkdir(inside(d));
      await mkdir(neighbor(d));
      await mkdir(join(d.folder, "not-a-repository"));
      await symlink(inside(d), alias(d));
    },
  });
}
async function snapshots(d: DaemonCase) {
  const files = (await readdir(join(d.state, "sessions")))
    .filter((name) => /^[a-f0-9]{32}\.json$/.test(name))
    .sort();
  return Promise.all(
    files.map(async (name) => ({
      name,
      digest: createHash("sha256")
        .update(await readFile(join(d.state, "sessions", name)))
        .digest("hex"),
    })),
  );
}
async function clean(d: DaemonCase) {
  expect((d.browser as NonNullable<typeof d.browser>).errors).toHaveLength(0);
  await d[Symbol.asyncDispose]();
  expect(d.evidence.terminalsAfterCleanup).toBe("");
  expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
  expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
}
export default scenario("mcp-repository-and-directory-filters", {
  tags: ["mcp", "vcs", "sessions", "browser", "daemon"],
  timeout: 180000,
})
  .resource("daemon", open, { timeout: 90000 })
  .step(
    "Filter real mixed Git and Jj sessions by repository identity and canonical directory without changing their records or snapshotting dirty work",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.evaluate((cwd) => {
        location.hash = `#/new/${encodeURIComponent(cwd)}`;
      }, d.worktree);
      await b.page.locator(".content-pane .draft-input").fill("MCP_FILTER_CALLER");
      await b.page
        .locator(".content-pane")
        .getByRole("button", { name: "Start the session", exact: true })
        .click();
      await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
      const caller = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
      const record = JSON.parse(
        await readFile(join(d.state, "sessions", `${caller}.json`), "utf8"),
      ) as { mcp_secret: string };
      const mcp = new FilterMcp(d, record.mcp_secret);
      const start = async (cwd: string, prompt: string, worktree?: string) =>
        (
          await mcp.data<{ id: string }>("start_session", {
            cwd,
            agent: "mcp-filter-test",
            prompt,
            ...(worktree ? { worktree } : {}),
          })
        ).id;
      const gitLinked = await start(d.worktree, "MCP_FILTER_GIT_LINKED", "git-linked");
      expect(await exists(join(linked(d), ".git"))).toBe(true);
      expect(await exists(join(linked(d), ".jj"))).toBe(false);
      await execute("jj", [...config, "git", "init", "--colocate", d.worktree], { env: d.env });
      await jj(
        d,
        d.worktree,
        "workspace",
        "add",
        "--no-colocate",
        "--name",
        "filter-jj-only",
        jjOnly(d),
      );
      expect(await exists(join(jjOnly(d), ".jj"))).toBe(true);
      expect(await exists(join(jjOnly(d), ".git"))).toBe(false);
      const native = {
        caller,
        gitLinked,
        jj: await start(jjOnly(d), "MCP_FILTER_JJ_ONLY"),
        inside: await start(inside(d), "MCP_FILTER_INSIDE"),
        neighbor: await start(neighbor(d), "MCP_FILTER_NEIGHBOR"),
        other: await start(other(d), "MCP_FILTER_OTHER"),
      };
      const all = await mcp.data<Listed[]>("sessions");
      expect(ids(all)).toEqual(Object.values(native).sort());
      expect(all.find((session) => session.id === caller)?.yours).toBe(true);
      expect(all.find((session) => session.id === gitLinked)?.cwd).toBe(linked(d));
      expect(all.find((session) => session.id === native.jj)?.cwd).toBe(jjOnly(d));
      const before = await snapshots(d);
      const commitBefore = await jj(
        d,
        d.worktree,
        "--ignore-working-copy",
        "log",
        "-r",
        "@",
        "--no-graph",
        "-T",
        "commit_id",
      );
      await writeFile(
        join(d.worktree, "unsnapshotted-filter.txt"),
        "Filtering must leave this unsnapshotted.\n",
      );
      const expected = Object.entries(native)
        .filter(([kind]) => kind !== "other")
        .map(([, id]) => id)
        .sort();
      const byRepo = await mcp.data<Listed[]>("sessions", { repo: d.worktree });
      b.evidence.filtered = {
        native,
        all,
        source: d.worktree,
        linked: linked(d),
        jjOnly: jjOnly(d),
        other: other(d),
        byRepo,
        expected,
      };
      b.evidence.mcpExchanges = mcp.exchanges;
      await d.capture("daemon-mcp-filters-mixed-repositories");
      expect(ids(byRepo)).toEqual(expected);
      expect(ids(await mcp.data<Listed[]>("sessions", { repo: linked(d) }))).toEqual(expected);
      expect(ids(await mcp.data<Listed[]>("sessions", { repo: jjOnly(d) }))).toEqual(expected);
      expect(ids(await mcp.data<Listed[]>("sessions", { dir: inside(d) }))).toEqual([
        native.inside,
      ]);
      expect(ids(await mcp.data<Listed[]>("sessions", { dir: alias(d) }))).toEqual([native.inside]);
      expect(
        ids(
          await mcp.data<Listed[]>("sessions", { repo: d.worktree, dir: join(d.folder, "linked") }),
        ),
      ).toEqual([gitLinked]);
      expect(
        await mcp.data<Listed[]>("sessions", { repo: d.worktree, dir: other(d) }),
      ).toHaveLength(0);
      for (const args of [
        { repo: "relative-repository" },
        { dir: "relative-directory" },
        { repo: join(d.worktree, "README.md") },
        { dir: join(d.worktree, "README.md") },
        { repo: join(d.folder, "not-a-repository") },
      ]) {
        const rejected = await mcp.call("sessions", args);
        expect(rejected.error).toBeUndefined();
        expect(rejected.result?.isError).toBe(true);
        expect(rejected.result?.content?.[0]?.text).toMatch(
          /absolute|folder|directory|repository/i,
        );
      }
      expect(ids(await mcp.data<Listed[]>("sessions"))).toEqual(ids(all));
      const after = await snapshots(d);
      expect(after).toEqual(before);
      const commitAfter = await jj(
        d,
        d.worktree,
        "--ignore-working-copy",
        "log",
        "-r",
        "@",
        "--no-graph",
        "-T",
        "commit_id",
      );
      expect(commitAfter).toBe(commitBefore);
      expect(await readFile(join(d.worktree, "unsnapshotted-filter.txt"), "utf8")).toBe(
        "Filtering must leave this unsnapshotted.\n",
      );
      b.evidence.readOnly = { before, after, commitBefore, commitAfter };
      b.evidence.mcpExchanges = mcp.exchanges;
      mcp.assertNoCredentialInEvidence(b.evidence);
      await d.capture("daemon-mcp-filters-read-only");
      await clean(d);
    },
  )
  .build();
