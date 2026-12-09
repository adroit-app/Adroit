import { execFile } from "node:child_process";
import { access, appendFile, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const execute = promisify(execFile);
const agent = fileURLToPath(new URL("./startup-options-agent.pl", import.meta.url));
const area = ".content-pane .draft-input";
const where = '.content-pane input[aria-label="Starts in"]';
const name = '.content-pane input[aria-label="New worktree"]';
const base = '.content-pane select[aria-label="Worktree base"]';
const revision = '.content-pane input[aria-label="Base revision"]';
const start = '.content-pane button[aria-label="Start the session"]';
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const destination = (d: DaemonCase) => join(d.folder, "future", "trees", "preview-one");
const engine = (d: DaemonCase) => `Engine ${basename(d.folder).slice(-6)} preview-one`;
type Entry = { configId: string; type: string; value: string | boolean };
type Event = {
  phase: string;
  pid: number;
  cwd?: string;
  actualCwd?: string;
  context?: string;
  initial?: Entry[];
  values?: Record<string, string | boolean>;
  prompt?: { text?: string }[];
};
async function events(d: DaemonCase): Promise<Event[]> {
  return (await readFile(join(d.folder, "startup-events.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function git(d: DaemonCase, cwd: string, ...args: string[]) {
  return (await execute("git", ["-C", cwd, ...args], { env: d.env })).stdout.trim();
}
async function open(test: string) {
  return DaemonCase.open(`daemon-worktree-base-${test}`, {
    extensions: { "adroit.git": true },
    picker: () => ({ roots: [], ghq: false }),
    agent: {
      name: "worktree-base-test",
      acpSdk: "5.6.1",
      command: (folder) => ["perl", agent, folder, "1", basename(folder).slice(-6)],
    },
    prepare: async (d) => {
      const config = [
        "--config",
        'user.name="Worktree Base Fixture"',
        "--config",
        'user.email="base@example.invalid"',
      ];
      await execute("jj", [...config, "git", "init", "--colocate", d.worktree], { env: d.env });
      const jj = async (...args: string[]) =>
        (await execute("jj", ["-R", d.worktree, ...config, ...args], { env: d.env })).stdout.trim();
      await jj("describe", "-m", "test: provide earlier worktree base");
      await writeFile(join(d.worktree, "base.txt"), "EARLIER_BASE 日本語\n");
      await jj("new", "-m", "test: change the current source base");
      const earlier = await jj("log", "-r", "@-", "--no-graph", "-T", "commit_id");
      await writeFile(join(d.worktree, "base.txt"), "CURRENT_BASE 日本語\n");
      await jj("new", "-m", "test: leave the current worktree base ready");
      await jj("bookmark", "create", "main", "-r", "@-");
      const current = await git(d, d.worktree, "rev-parse", "HEAD");
      expect(await git(d, d.worktree, "show", "HEAD:base.txt")).toBe("CURRENT_BASE 日本語");
      expect(earlier).not.toBe(current);
      await writeFile(
        join(d.folder, "fixture-revisions.json"),
        JSON.stringify({ earlier, current }),
      );
      await appendFile(
        join(d.worktree, ".git", "config"),
        `\n[wt]\n\tbasedir = ${JSON.stringify(join(d.folder, "future", "trees"))}\n`,
      );
    },
  });
}
async function prepareDraft(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.evaluate(() => {
    location.hash = "#/new";
  });
  await b.page.locator(area).waitFor();
  expect(await b.page.locator(base).isVisible()).toBe(false);
  await b.page.locator(where).fill(d.worktree);
  await b.page.locator(where).press("Tab");
  await b.page.locator(name).fill("preview-one");
  await b.page.locator(name).press("Tab");
  await b.page.locator(base).waitFor();
  expect(await b.page.locator(base).inputValue()).toBe("current");
  expect(
    await b.page
      .locator(base)
      .locator("option")
      .evaluateAll((nodes) =>
        nodes.map((node) => ({ value: node.getAttribute("value"), label: node.textContent })),
      ),
  ).toEqual([
    { value: "current", label: "Current work" },
    { value: "revision", label: "Another revision…" },
  ]);
  await ready(d);
}
async function ready(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.getByLabel(engine(d), { exact: true }).waitFor();
  await d.until(async () => b.page.locator(start).isEnabled());
  expect(
    await b.page.locator('.content-pane button[aria-label="Refresh agent options"]').isVisible(),
  ).toBe(false);
}
async function noStart(d: DaemonCase) {
  expect(await exists(join(d.folder, "future"))).toBe(false);
  expect(
    (await events(d)).filter((event) => event.phase === "setup" || event.phase === "prompt"),
  ).toHaveLength(0);
  expect(
    (await readdir(join(d.state, "sessions")).catch(() => [])).filter((file) =>
      file.endsWith(".json"),
    ),
  ).toHaveLength(0);
}
async function submit(d: DaemonCase, prompt: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.locator(area).fill(prompt);
  await b.page.locator(start).click();
  await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
  await d.until(async () =>
    (await events(d)).some(
      (event) => event.phase === "prompt" && event.prompt?.some((part) => part.text === prompt),
    ),
  );
  const log = await events(d),
    firstPrompt = log.find((event) => event.phase === "prompt") as Event;
  const processEvents = log.filter((event) => event.pid === firstPrompt.pid);
  const setup = processEvents.find((event) => event.phase === "setup") as Event;
  expect(processEvents.map((event) => event.phase)).toEqual(["initialize", "setup", "prompt"]);
  expect(setup.actualCwd).toBe(destination(d));
  b.evidence.nativeStartup = { log, setup, firstPrompt };
  return { setup, firstPrompt };
}
async function clean(d: DaemonCase) {
  expect((d.browser as NonNullable<typeof d.browser>).errors).toHaveLength(0);
  await d[Symbol.asyncDispose]();
  expect(d.evidence.terminalsAfterCleanup).toBe("");
  expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
  expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
}
const test = (name: string) =>
  scenario(`worktree-base-${name}`, {
    tags: ["worktree", "startup-options", "browser", "daemon"],
    timeout: 120000,
  }).resource("daemon", () => open(name), { timeout: 90000 });
export default [
  test("earlier-revision")
    .step(
      "Reload startup choices for a custom base and create the actual Git worktree at an earlier commit",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        const commits = JSON.parse(
          await readFile(join(d.folder, "fixture-revisions.json"), "utf8"),
        ) as { earlier: string; current: string };
        await prepareDraft(d);
        await b.page.getByLabel(engine(d), { exact: true }).selectOption("deliberate");
        const before = (await events(d)).filter(
          (event) => event.phase === "options_requested" && event.cwd === destination(d),
        ).length;
        await b.page.locator(base).selectOption("revision");
        await b.page.locator(revision).fill(commits.earlier);
        await b.page.locator(revision).press("Tab");
        await d.until(
          async () =>
            (await events(d)).filter(
              (event) => event.phase === "options_requested" && event.cwd === destination(d),
            ).length > before,
        );
        await ready(d);
        expect(await b.page.getByLabel(engine(d), { exact: true }).inputValue()).toBe("swift");
        await noStart(d);
        await b.page.getByLabel(engine(d), { exact: true }).selectOption("deliberate");
        await d.capture("daemon-worktree-base-earlier-uncreated");
        const { setup, firstPrompt } = await submit(d, "Start from earlier base 日本語");
        expect(setup.initial).toEqual([
          { configId: "engine-preview-one", type: "id", value: "deliberate" },
        ]);
        expect(firstPrompt.values).toEqual({ "engine-preview-one": "deliberate" });
        const actualHead = await git(d, destination(d), "rev-parse", "HEAD");
        expect(actualHead).toBe(commits.earlier).not.toBe(commits.current);
        expect(await readFile(join(destination(d), "base.txt"), "utf8")).toBe(
          "EARLIER_BASE 日本語\n",
        );
        expect(await git(d, d.worktree, "rev-parse", "HEAD")).toBe(commits.current);
        b.evidence.base = { ...commits, actualHead, destination: destination(d) };
        await d.capture("daemon-worktree-base-earlier-started");
        await clean(d);
      },
    )
    .build(),
  test("current-default")
    .step(
      "Keep the ordinary current-work default and start the new worktree at the source HEAD",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        const commits = JSON.parse(
          await readFile(join(d.folder, "fixture-revisions.json"), "utf8"),
        ) as { earlier: string; current: string };
        await prepareDraft(d);
        expect(await b.page.locator(revision).isVisible()).toBe(false);
        await noStart(d);
        await submit(d, "Keep current work as the default");
        const actualHead = await git(d, destination(d), "rev-parse", "HEAD");
        expect(actualHead).toBe(commits.current).not.toBe(commits.earlier);
        expect(await readFile(join(destination(d), "base.txt"), "utf8")).toBe(
          "CURRENT_BASE 日本語\n",
        );
        b.evidence.base = { ...commits, actualHead };
        await d.capture("daemon-worktree-base-current-started");
        await clean(d);
      },
    )
    .build(),
  test("invalid-preserves-draft")
    .step(
      "Reject blank custom bases even on Cmd+Enter and reject invalid revisions without creating sessions or worktrees",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await prepareDraft(d);
        await b.page.locator(base).selectOption("revision");
        const prompt = "Keep my invalid-base draft 日本語";
        await b.page.locator(area).fill(prompt);
        await b.page.keyboard.press("Meta+Enter");
        const error = b.page
          .locator('.content-pane [role="alert"]')
          .filter({ hasText: /revision/i });
        await error.waitFor();
        expect(await b.page.locator(revision).inputValue()).toBe("");
        expect(await b.page.locator(area).inputValue()).toBe(prompt);
        await noStart(d);
        b.evidence.emptyBase = {
          problem: await error.textContent(),
          hash: new URL(b.page.url()).hash,
        };
        await d.capture("daemon-worktree-base-empty-refused");
        const invalid = `missing-base-${basename(d.folder)}`;
        await b.page.locator(revision).fill(invalid);
        await b.page.locator(revision).press("Tab");
        await d.until(async () => b.page.locator(start).isEnabled());
        await b.page.locator(area).focus();
        await b.page.keyboard.press("Meta+Enter");
        await error.filter({ hasText: /Needed a single revision/ }).waitFor();
        expect(await b.page.locator(area).inputValue()).toBe(prompt);
        expect(await b.page.locator(revision).inputValue()).toBe(invalid);
        expect(new URL(b.page.url()).hash).toBe("#/new");
        await noStart(d);
        b.evidence.invalidBase = {
          revision: invalid,
          problem: await error.textContent(),
          log: await events(d),
        };
        await d.capture("daemon-worktree-base-invalid-refused");
        await clean(d);
      },
    )
    .build(),
];
