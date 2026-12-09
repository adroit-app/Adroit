import { execFile } from "node:child_process";
import { access, mkdir, readFile, realpath, stat, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const execute = promisify(execFile);
const fixture = fileURLToPath(new URL("./scratch-agent.pl", import.meta.url));
const nav = '.sidebar nav[aria-label="Sessions"]';
const area = ".content-pane .draft-input";
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const row = (d: DaemonCase, key: string) =>
  (d.browser as NonNullable<typeof d.browser>).page.locator(
    `${nav} [data-key=${JSON.stringify(key)}]`,
  );
const root = (d: DaemonCase) => join(d.folder, "scratch-root");
const nested = (d: DaemonCase) => join(root(d), "nested-git");
const temporary = (d: DaemonCase) => join(d.folder, "throwaway-task");
const tempGit = (d: DaemonCase) => join(d.folder, "temporary-git-project");
async function git(d: DaemonCase, path: string) {
  await execute(
    "jj",
    [
      "--config",
      'user.name="Scratch Fixture"',
      "--config",
      'user.email="scratch@example.invalid"',
      "git",
      "init",
      "--colocate",
      path,
    ],
    { env: d.env },
  );
}
function open(name: string, populated: boolean) {
  return DaemonCase.open(`daemon-scratch-tree-${name}`, {
    scratchDir: (folder) => join(folder, "scratch-root"),
    agent: {
      name: "scratch-test",
      acpSdk: "5.6.1",
      command: (folder) => ["perl", fixture, join(folder, "scratch-events.jsonl")],
    },
    picker: () => ({ roots: [], ghq: false }),
    prepare: async (d) => {
      await git(d, d.worktree);
      await mkdir(temporary(d));
      if (populated) {
        await mkdir(root(d));
        await git(d, nested(d));
        await symlink(nested(d), join(d.folder, "scratch-alias"));
        await git(d, tempGit(d));
      }
    },
  });
}
async function session(d: DaemonCase, cwd: string, marker: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.evaluate((cwd) => {
    location.hash = `#/new/${encodeURIComponent(cwd)}`;
  }, cwd);
  await b.page.waitForFunction(
    (cwd) =>
      document.querySelector<HTMLInputElement>('.content-pane input[aria-label="Starts in"]')
        ?.value === cwd,
    cwd,
  );
  await b.page.locator(area).fill(marker);
  await b.page
    .locator(".content-pane")
    .getByRole("button", { name: "Start the session", exact: true })
    .click();
  await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
  const id = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
  await d.until(async () =>
    (await readFile(join(d.folder, "scratch-events.jsonl"), "utf8").catch(() => "")).includes(
      marker,
    ),
  );
  const record = JSON.parse(await readFile(join(d.state, "sessions", `${id}.json`), "utf8")) as {
    cwd: string;
  };
  expect(await realpath(record.cwd)).toBe(await realpath(cwd));
  await row(d, `session:${id}`).first().waitFor();
  return id;
}
async function startTerminal(d: DaemonCase, cwd: string) {
  const id = (await d.terminal("start", ["--cwd", cwd, "--", "/bin/sh"])).stdout.trim();
  expect(id).toMatch(/^[a-f0-9]{32}$/);
  await row(d, `terminal:${id}`).first().waitFor();
  return id;
}
async function visible(d: DaemonCase, marker: string) {
  await (d.browser as NonNullable<typeof d.browser>).page.waitForFunction(
    (marker) =>
      Array.from(document.querySelectorAll(".content-pane .terminal-screen [data-row]"))
        .map((row) => row.textContent ?? "")
        .join("")
        .includes(marker),
    marker,
  );
}
async function shell(d: DaemonCase, id: string, cwd: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await row(d, `terminal:${id}`).first().click();
  await b.page
    .locator(
      `.content-pane .terminal-screen[data-terminal-id="${id}"] .term-view[data-state="connected"]`,
    )
    .waitFor();
  await b.page.waitForFunction(
    (id) =>
      Array.from(
        document.querySelectorAll(
          `.content-pane .terminal-screen[data-terminal-id="${id}"] [data-row]`,
        ),
      ).some((node) => node.textContent?.includes("$")),
    id,
  );
  const input = b.page.locator(`.content-pane .terminal-screen[data-terminal-id="${id}"] textarea`);
  await input.focus();
  await b.page.keyboard.type("printf '\\nTREE_SHELL_CWD=%s\\n' \"$PWD\"");
  await b.page.keyboard.press("Enter");
  await visible(d, `TREE_SHELL_CWD=${cwd}`);
}
async function facts(d: DaemonCase) {
  return (d.browser as NonNullable<typeof d.browser>).page
    .locator(".terminal-facts")
    .evaluate((dl) =>
      Object.fromEntries(
        Array.from(dl.querySelectorAll("dt")).map((dt) => [
          dt.textContent,
          dt.nextElementSibling?.textContent,
        ]),
      ),
    );
}
async function tree(d: DaemonCase) {
  return (d.browser as NonNullable<typeof d.browser>).page
    .locator(`${nav} > .list-row`)
    .evaluateAll((nodes) =>
      nodes.map((node) => ({
        key: (node as HTMLElement).dataset.key ?? "",
        name: node.querySelector(".list-row-name")?.textContent ?? "",
        depth: Number((node as HTMLElement).dataset.depth),
        title: node.getAttribute("title"),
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
const test = (name: string, populated: boolean) =>
  scenario(`scratch-tree-${name}`, {
    tags: ["scratch", "tree", "browser", "daemon"],
    timeout: 180000,
  }).resource("daemon", () => open(name, populated), { timeout: 90000 });

export default [
  test("classification-and-cleanup", true)
    .step(
      "Group real root, nested Git, symlink and temporary ACP work while retaining actual Git terminal details",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        const ids = {
          root: await session(d, root(d), "TREE_ROOT_SESSION"),
          nested: await session(d, nested(d), "TREE_NESTED_GIT_SESSION"),
          alias: await session(d, join(d.folder, "scratch-alias"), "TREE_ALIAS_SESSION"),
          temporary: await session(d, temporary(d), "TREE_TEMPORARY_SESSION"),
        };
        const terminals = {
          root: await startTerminal(d, root(d)),
          nested: await startTerminal(d, nested(d)),
          temporary: await startTerminal(d, temporary(d)),
          git: await startTerminal(d, tempGit(d)),
        };
        const scratchKey = `workspace:scratch:${await realpath(root(d))}`;
        await row(d, scratchKey).waitFor();
        expect(await row(d, scratchKey).locator(".list-row-name").textContent()).toBe("Scratch");
        expect(await row(d, `workspace:${nested(d)}`).count()).toBe(0);
        expect(await row(d, `worktree:scratch:${join(d.folder, "scratch-alias")}`).count()).toBe(0);
        for (const path of [nested(d), temporary(d)]) {
          const child = row(d, `worktree:scratch:${await realpath(path)}`);
          expect(await child.locator(".list-row-name").textContent()).toBe(basename(path));
          await child.click();
        }
        const rows = await tree(d);
        b.evidence.groupedTree = { ids, terminals, rows };
        const heads = rows.filter((one) => one.key.startsWith("workspace:"));
        expect(heads.at(-1)?.key).toBe(scratchKey);
        expect(heads.some((one) => one.key === `workspace:${tempGit(d)}`)).toBe(true);
        const scratchRows = rows.slice(rows.findIndex((one) => one.key === scratchKey));
        for (const id of Object.values(ids))
          expect(scratchRows.some((one) => one.key === `session:${id}`)).toBe(true);
        for (const id of [terminals.root, terminals.nested, terminals.temporary])
          expect(scratchRows.some((one) => one.key === `terminal:${id}`)).toBe(true);
        expect(scratchRows.some((one) => one.key === `terminal:${terminals.git}`)).toBe(false);
        expect(scratchRows.filter((one) => one.key === `session:${ids.nested}`)).toHaveLength(2);
        expect(scratchRows.filter((one) => one.key === `session:${ids.alias}`)).toHaveLength(2);
        await shell(d, terminals.nested, await realpath(nested(d)));
        const nestedFacts = await facts(d);
        expect(nestedFacts)
          .toHaveProperty("Workspace", nested(d))
          .toHaveProperty("Worktree", nested(d));
        await shell(d, terminals.git, await realpath(tempGit(d)));
        const gitFacts = await facts(d);
        expect(gitFacts)
          .toHaveProperty("Workspace", tempGit(d))
          .toHaveProperty("Worktree", tempGit(d));
        b.evidence.realGitPlaces = { nestedFacts, gitFacts };
        await d.capture("daemon-scratch-tree-grouped");
        return { ids, terminals, scratchKey };
      },
    )
    .step(
      "Remove stopped temporary work and its empty child without dropping kept root or nested sessions",
      async ({ resources: { daemon: d }, previous }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await row(d, `session:${previous.ids.temporary}`).first().click();
        await b.page
          .locator('.content-pane button[title="Session actions"]')
          .filter({ hasText: /^Stop$/ })
          .click();
        await row(d, `session:${previous.ids.temporary}`).first().waitFor({ state: "detached" });
        await row(d, `terminal:${previous.terminals.temporary}`).first().click();
        await b.page
          .locator(".content-pane")
          .getByRole("button", { name: "Stop terminal", exact: true })
          .click();
        await row(d, `terminal:${previous.terminals.temporary}`)
          .first()
          .waitFor({ state: "detached" });
        await row(d, `worktree:scratch:${temporary(d)}`).waitFor({ state: "detached" });
        expect(await row(d, previous.scratchKey).count()).toBe(1);
        expect(await row(d, `session:${previous.ids.root}`).count()).toBeGreaterThan(0);
        expect(await row(d, `session:${previous.ids.nested}`).count()).toBeGreaterThan(0);
        b.evidence.cleanedTree = await tree(d);
        await d.capture("daemon-scratch-tree-stopped-temporary");
        await clean(d);
      },
    )
    .build(),
  test("lazy-live-root", false)
    .step(
      "Read temporary-only Scratch without creating its root, then lazily use the live root for shell and Neovim",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await d.terminal("stop", [d.seed]);
        const id = await startTerminal(d, temporary(d));
        const old = root(d),
          current = join(d.folder, "live-scratch-root");
        const heading = row(d, `workspace:scratch:${old}`);
        await heading.waitFor();
        expect(await exists(old)).toBe(false);
        await b.page.evaluate(() => {
          location.hash = "#/new";
        });
        await b.page.locator(area).waitFor();
        const where = b.page.locator('.content-pane input[aria-label="Starts in"]');
        await where.fill(d.worktree);
        await where.press("Tab");
        const unsent = "Tree Scratch keeps cached draft 日本語";
        await b.page.locator(area).fill(unsent);
        await where.focus();
        const before = b.page.url();
        expect(await where.inputValue()).toBe(d.worktree);
        await heading.getByTitle("Start a session here", { exact: true }).click();
        await b.page.locator(area).waitFor();
        const cachedDraft = await b.page.locator(area).evaluate((node) => ({
          focused: document.activeElement === node,
          activeTag: document.activeElement?.tagName,
          text: (node as HTMLTextAreaElement).value,
          cwd: document.querySelector<HTMLInputElement>(
            '.content-pane input[aria-label="Starts in"]',
          )?.value,
        }));
        b.evidence.cachedDraft = { before, after: b.page.url(), ...cachedDraft };
        await d.capture("daemon-scratch-tree-cached-project-reset");
        expect(b.page.url()).toBe(before);
        expect(new URL(b.page.url()).hash).toBe("#/new");
        expect(cachedDraft.cwd).toBe("");
        expect(cachedDraft.focused).toBe(true);
        expect(cachedDraft.text).toBe(unsent);
        expect(await exists(old)).toBe(false);
        await d.capture("daemon-scratch-tree-root-uncreated");
        const settings = await readFile(d.settings, "utf8");
        await writeFile(
          d.settings,
          settings.replace(/^scratch_dir\s*=.*$/m, `scratch_dir = ${JSON.stringify(current)}`),
        );
        const group = b.page.locator(`${nav} [data-terminal-cwd=""]`).first();
        expect(await group.getAttribute("data-terminal-cwd")).toBe("");
        await group.getByRole("button", { name: "Open shell here", exact: true }).click();
        await b.page.waitForURL(/#\/terminal\/[a-f0-9]{32}$/);
        const shellId = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
        await shell(d, shellId, current);
        expect((await stat(current)).mode & 0o777).toBe(0o700);
        expect(await exists(old)).toBe(false);
        await row(d, `workspace:scratch:${current}`).waitFor();
        await d.capture("daemon-scratch-tree-live-root-shell");
        await row(d, `terminals:scratch:${current}`)
          .getByRole("button", { name: "Open Neovim here", exact: true })
          .click();
        await b.page.waitForURL(
          (url) => /#\/terminal\/[a-f0-9]{32}$/.test(url.href) && !url.href.endsWith(shellId),
        );
        const input = b.page.locator(".content-pane .terminal-screen textarea");
        await input.focus();
        await b.page.keyboard.press("Escape");
        await b.page.keyboard.type(":echo 'TREE_NVIM_CWD=' . getcwd()");
        await b.page.keyboard.press("Enter");
        await visible(d, `TREE_NVIM_CWD=${current}`);
        b.evidence.lazyRoot = { old, current, temporaryTerminal: id, shellId, rows: await tree(d) };
        await d.capture("daemon-scratch-tree-live-root-neovim");
        await b.page.keyboard.press("Escape");
        await b.page.keyboard.type(":qa!");
        await b.page.keyboard.press("Enter");
        await clean(d);
      },
    )
    .build(),
];
