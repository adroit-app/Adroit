import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, writeFile, access, appendFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const fixture = fileURLToPath(new URL("./startup-options-agent.pl", import.meta.url));
const execute = promisify(execFile);
const area = ".content-pane .draft-input";
const where = '.content-pane input[aria-label="Starts in"]';
const start = '.content-pane button[aria-label="Start the session"]';
const retry = '.content-pane button[aria-label="Refresh agent options"]';
const scratch = (d: DaemonCase) => join(d.folder, "missing-scratch");
const nonce = (d: DaemonCase) => basename(d.folder).slice(-6);
const label = (d: DaemonCase, kind: string, context = "scratch") =>
  `${kind} ${nonce(d)} ${context}`;
type Entry = { configId: string; type: string; value: string | boolean };
type Event = {
  phase: string;
  pid: number;
  cwd?: string;
  context?: string;
  initial?: Entry[];
  values?: Record<string, string | boolean>;
  prompt?: { type: string; text?: string }[];
};
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
async function events(d: DaemonCase): Promise<Event[]> {
  return (await readFile(join(d.folder, "startup-events.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
function open(name: string, supported: boolean) {
  const worktree = name === "worktree-context";
  return DaemonCase.open(`daemon-startup-options-${name}`, {
    extensions: worktree ? { "adroit.git": true } : undefined,
    scratchDir: (folder) => join(folder, "missing-scratch"),
    agent: {
      name: "startup-test",
      acpSdk: "5.6.1",
      command: (folder) => [
        "perl",
        fixture,
        folder,
        supported ? "1" : "0",
        basename(folder).slice(-6),
      ],
    },
    picker: () => ({ roots: [], ghq: false }),
    prepare: async (d) => {
      await mkdir(join(d.folder, "slow"));
      await mkdir(join(d.folder, "fast"));
      if (worktree) {
        const config = [
          "--config",
          'user.name="Startup Fixture"',
          "--config",
          'user.email="startup@example.invalid"',
        ];
        await execute("jj", [...config, "git", "init", "--colocate", d.worktree], { env: d.env });
        await execute(
          "jj",
          ["-R", d.worktree, ...config, "describe", "-m", "test: provide startup worktree content"],
          { env: d.env },
        );
        await writeFile(join(d.worktree, "README.md"), "Startup worktree fixture 日本語\n");
        await execute(
          "jj",
          [
            "-R",
            d.worktree,
            ...config,
            "new",
            "-m",
            "test: leave the startup worktree source ready",
          ],
          { env: d.env },
        );
        await execute(
          "jj",
          ["-R", d.worktree, ...config, "bookmark", "create", "main", "-r", "@-"],
          { env: d.env },
        );
        await appendFile(
          join(d.worktree, ".git", "config"),
          `\n[wt]\n\tbasedir = ${JSON.stringify(join(d.folder, "future", "trees"))}\n`,
        );
      }
    },
  });
}
async function draft(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.evaluate(() => {
    location.hash = "#/new";
  });
  await b.page.locator(area).waitFor();
  expect(await b.page.locator('.content-pane select[aria-label="Agent setup"]').inputValue()).toBe(
    "startup-test",
  );
  expect(await b.page.locator(where).inputValue()).toBe("");
}
async function ready(d: DaemonCase, context = "scratch") {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.getByLabel(label(d, "Engine", context), { exact: true }).waitFor();
  await d.until(async () => b.page.locator(start).isEnabled());
  expect(await b.page.locator(retry).isVisible()).toBe(false);
}
async function queryOnly(d: DaemonCase) {
  expect(await exists(scratch(d))).toBe(false);
  expect(
    (await events(d)).filter((event) => event.phase === "setup" || event.phase === "prompt"),
  ).toHaveLength(0);
  expect(
    (await readdir(join(d.state, "sessions")).catch(() => [])).filter((name) =>
      name.endsWith(".json"),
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
  const log = await events(d);
  const firstPrompt = log.find((event) => event.phase === "prompt") as Event;
  const process = log.filter((event) => event.pid === firstPrompt.pid);
  const setup = process.find((event) => event.phase === "setup") as Event;
  expect(process.map((event) => event.phase)).toEqual(["initialize", "setup", "prompt"]);
  expect(log.filter((event) => event.phase === "unexpected")).toHaveLength(0);
  b.evidence.nativeStartup = { setup, firstPrompt, process };
  return { setup, firstPrompt };
}
async function clean(d: DaemonCase) {
  expect((d.browser as NonNullable<typeof d.browser>).errors).toHaveLength(0);
  await d[Symbol.asyncDispose]();
  expect(d.evidence.terminalsAfterCleanup).toBe("");
  expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
  expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
}
const test = (name: string, supported = true) =>
  scenario(`startup-options-${name}`, {
    tags: ["startup-options", "session", "browser", "daemon"],
    timeout: 120000,
  }).resource("daemon", () => open(name, supported), { timeout: 90000 });

export default [
  test("selected-before-first-prompt")
    .step(
      "Read dynamic native options without creating Scratch, preserve option priority and groups, then apply only edits before the first prompt",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await draft(d);
        await ready(d);
        await queryOnly(d);
        const engine = b.page.getByLabel(label(d, "Engine"), { exact: true });
        const policy = b.page.getByLabel(label(d, "Policy"), { exact: true });
        expect(await engine.inputValue()).toBe("swift");
        expect(await policy.inputValue()).toBe("ask");
        const groups = await engine.locator("optgroup").evaluateAll((nodes) =>
          nodes.map((node) => ({
            name: node.getAttribute("label"),
            values: Array.from(node.querySelectorAll("option")).map((option) => option.value),
          })),
        );
        expect(groups).toEqual([
          { name: `Everyday ${nonce(d)}`, values: ["swift"] },
          { name: `Deep ${nonce(d)}`, values: ["deliberate"] },
        ]);
        const order = await b.page
          .locator(".content-pane select, .content-pane input")
          .evaluateAll((nodes) =>
            nodes
              .map((node) => node.getAttribute("aria-label"))
              .filter((name) => /^(Engine|Policy|Trace|Retain) /.test(name ?? "")),
          );
        expect(order).toEqual(
          ["Engine", "Policy", "Trace", "Retain"].map((kind) => label(d, kind)),
        );
        await engine.selectOption("deliberate");
        await policy.selectOption("review");
        await b.page.getByLabel(label(d, "Trace"), { exact: true }).check();
        expect(await b.page.getByLabel(label(d, "Retain"), { exact: true }).isChecked()).toBe(true);
        await d.capture("daemon-startup-options-selected-uncreated");
        const { setup, firstPrompt } = await submit(d, "Native startup selection 日本語");
        expect(setup.initial).toEqual([
          { configId: "engine-scratch", type: "id", value: "deliberate" },
          { configId: "policy-scratch", type: "id", value: "review" },
          { configId: "trace-scratch", type: "boolean", value: true },
        ]);
        expect(setup.cwd).toBe(scratch(d));
        expect(firstPrompt.values).toEqual({
          "engine-scratch": "deliberate",
          "policy-scratch": "review",
          "trace-scratch": true,
        });
        await d.capture("daemon-startup-options-first-prompt");
        await clean(d);
      },
    )
    .build(),
  ...[true, false].map((supported) =>
    test(supported ? "native-defaults" : "unsupported-capability", supported)
      .step(
        "Keep native defaults and allow ordinary startup when options are unsupported",
        async ({ resources: { daemon: d } }) => {
          const b = d.browser as NonNullable<typeof d.browser>;
          await draft(d);
          if (supported) await ready(d);
          else {
            await d.until(async () =>
              (await events(d)).some((event) => event.phase === "initialize"),
            );
            await d.until(async () => b.page.locator(start).isEnabled());
            expect(await b.page.getByLabel(label(d, "Engine"), { exact: true }).count()).toBe(0);
          }
          expect(await b.page.locator(retry).isVisible()).toBe(false);
          await queryOnly(d);
          const { setup, firstPrompt } = await submit(
            d,
            supported ? "Keep startup defaults" : "Unsupported options still start",
          );
          expect(setup.initial).toEqual([]);
          expect(firstPrompt.values).toEqual({});
          const queries = (await events(d)).filter((event) => event.phase === "options_requested");
          expect(queries.length > 0).toBe(supported);
          b.evidence.queryCapability = { supported, queries };
          await clean(d);
        },
      )
      .build(),
  ),
  test("outdated-context")
    .step(
      "Discard a delayed old directory snapshot and start with only the latest directory's selections",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await draft(d);
        await ready(d);
        const slow = join(d.folder, "slow"),
          fast = join(d.folder, "fast");
        await b.page.locator(where).fill(slow);
        await b.page.locator(where).press("Tab");
        await d.until(async () =>
          (await events(d)).some(
            (event) => event.phase === "options_requested" && event.cwd === slow,
          ),
        );
        expect(await b.page.locator(start).isDisabled()).toBe(true);
        await b.page.locator(where).fill(fast);
        await b.page.locator(where).press("Tab");
        await ready(d, "fast");
        expect(
          await b.page.getByLabel(label(d, "Engine", "scratch"), { exact: true }).count(),
        ).toBe(0);
        await b.page
          .getByLabel(label(d, "Engine", "fast"), { exact: true })
          .selectOption("deliberate");
        await writeFile(join(d.folder, "allow-slow"), "Release the obsolete native query.\n");
        await d.until(async () =>
          (await events(d)).some(
            (event) => event.phase === "options_replied" && event.context === "slow",
          ),
        );
        const { setup, firstPrompt } = await submit(d, "Latest directory startup options");
        expect(setup.cwd).toBe(fast);
        expect(setup.initial).toEqual([
          { configId: "engine-fast", type: "id", value: "deliberate" },
        ]);
        expect(firstPrompt.values).toEqual({ "engine-fast": "deliberate" });
        expect(await exists(scratch(d))).toBe(false);
        b.evidence.contextQueries = (await events(d)).filter((event) =>
          event.phase.startsWith("options_"),
        );
        await d.capture("daemon-startup-options-latest-context");
        await clean(d);
      },
    )
    .build(),
  test("worktree-context")
    .step(
      "Plan options at the uncreated worktree target and discard choices when its name changes before actual startup",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await draft(d);
        await ready(d);
        await b.page.locator(where).fill(d.worktree);
        await b.page.locator(where).press("Tab");
        await d.until(async () =>
          (await events(d)).some(
            (event) => event.phase === "options_requested" && event.cwd === d.worktree,
          ),
        );
        await ready(d);
        const parent = join(d.folder, "future", "trees"),
          first = join(parent, "preview-one"),
          second = join(parent, "preview-two");
        const name = b.page.locator('.content-pane input[aria-label="New worktree"]');
        await name.fill("preview-one");
        await name.press("Tab");
        await d.capture("daemon-startup-options-worktree-query");
        await d
          .until(async () =>
            (await events(d)).some(
              (event) => event.phase === "options_requested" && event.cwd === first,
            ),
          )
          .finally(async () => {
            b.evidence.worktreePlan = {
              source: d.worktree,
              first,
              second,
              queries: (await events(d)).filter((event) => event.phase.startsWith("options_")),
              parentExists: await exists(parent),
              firstExists: await exists(first),
            };
          });
        await ready(d, "preview-one");
        expect(await exists(join(d.folder, "future"))).toBe(false);
        expect(await exists(first)).toBe(false);
        await b.page
          .getByLabel(label(d, "Engine", "preview-one"), { exact: true })
          .selectOption("deliberate");
        await name.fill("preview-two");
        await name.press("Tab");
        await ready(d, "preview-two");
        expect(
          await b.page.getByLabel(label(d, "Engine", "preview-one"), { exact: true }).count(),
        ).toBe(0);
        const engine = b.page.getByLabel(label(d, "Engine", "preview-two"), { exact: true });
        expect(await engine.inputValue()).toBe("swift");
        await queryOnly(d);
        expect(await exists(parent)).toBe(false);
        expect(await exists(second)).toBe(false);
        await engine.selectOption("deliberate");
        await d.capture("daemon-startup-options-worktree-uncreated");
        const { setup, firstPrompt } = await submit(d, "Future worktree startup options 日本語");
        expect(setup.cwd).toBe(second);
        expect(setup.initial).toEqual([
          { configId: "engine-preview-two", type: "id", value: "deliberate" },
        ]);
        expect(firstPrompt.values).toEqual({ "engine-preview-two": "deliberate" });
        expect(await readFile(join(second, "README.md"), "utf8")).toBe(
          "Startup worktree fixture 日本語\n",
        );
        expect(await exists(join(second, ".git"))).toBe(true);
        expect(await exists(first)).toBe(false);
        b.evidence.worktreeQueries = (await events(d)).filter((event) =>
          event.phase.startsWith("options_"),
        );
        await d.capture("daemon-startup-options-worktree-first-prompt");
        await clean(d);
      },
    )
    .build(),
];
