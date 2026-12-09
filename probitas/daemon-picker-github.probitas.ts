import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const execute = promisify(execFile);
const dialog = "dialog.command-picker";
const input = `${dialog} input[aria-label="Find a session or folder"]`;
const queryRow = (query: string) =>
  `${dialog} [role="option"][data-key=${JSON.stringify(`query:${query}`)}]`;
const cloneRow = (target: string) =>
  `${dialog} [role="option"][data-key=${JSON.stringify(`clone:${target}`)}]`;
const kept = (d: DaemonCase, owner: string, name: string) =>
  join(d.folder, "ghq", "github.com", owner, name);
type GhCall = { phase: string; args: string[]; host: string; pid: number };
async function calls(d: DaemonCase): Promise<GhCall[]> {
  return (await readFile(join(d.folder, "gh-calls.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function prepare(d: DaemonCase) {
  const source = join(d.folder, "source.git");
  const configArgs = [
    "--config",
    'user.name="GitHub fixture"',
    "--config",
    'user.email="fixture@example.invalid"',
  ];
  await execute("jj", [...configArgs, "git", "init", "--colocate", source], { env: d.env });
  const jj = (args: string[]) =>
    execute("jj", ["-R", source, ...configArgs, ...args], { env: d.env });
  await jj(["describe", "-m", "test: provide private-free GitHub clone fixture"]);
  await writeFile(join(source, "README.md"), "Owned GitHub provider clone fixture. 日本語\n");
  await jj(["new", "-m", "test: leave GitHub clone fixture ready"]);
  await jj(["bookmark", "create", "main", "-r", "@-"]);
  const remotes = join(d.folder, "remotes");
  for (const [owner, name] of [
    ["Team", "api-bridge"],
    ["Slow", "fast"],
  ]) {
    await mkdir(join(remotes, owner), { recursive: true });
    await symlink(source, join(remotes, owner, name));
    await symlink(source, join(remotes, owner, `${name}.git`));
  }
  const gitconfig = join(d.folder, "gitconfig");
  await writeFile(
    gitconfig,
    `[url "${pathToFileURL(remotes).href}/"]\n  insteadOf = https://github.com/\n[protocol "file"]\n  allow = always\n[credential]\n  helper =\n`,
  );
  const bin = join(d.folder, "bin");
  await mkdir(bin);
  await copyFile(fileURLToPath(new URL("./github-command.py", import.meta.url)), join(bin, "gh"));
  await chmod(join(bin, "gh"), 0o700);
  await mkdir(join(d.folder, "gh-config"), { mode: 0o700 });
  await mkdir(join(d.folder, "known", "github:Slow", "fast-shadow"), { recursive: true });
  Object.assign(d.env, {
    PATH: `${bin}:${process.env.PATH}`,
    ADROIT_GH_FIXTURE: d.folder,
    GH_HOST: "wrong.invalid",
    GH_CONFIG_DIR: join(d.folder, "gh-config"),
    GH_TOKEN: "",
    GITHUB_TOKEN: "",
    GH_ENTERPRISE_TOKEN: "",
    GITHUB_ENTERPRISE_TOKEN: "",
    GHQ_ROOT: join(d.folder, "ghq"),
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "0",
  });
}
const open = (name: string, enabled: boolean) =>
  DaemonCase.open(name, {
    prepare,
    extensions: { "adroit.github": enabled },
    picker: (folder) => ({ roots: [join(folder, "known", "github:Slow")], ghq: true }),
  });
async function ready(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.locator(`${dialog} [role="listbox"][aria-busy="false"]`).waitFor({ timeout: 15000 });
}
async function show(d: DaemonCase, query: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  const mac = await b.page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
  await b.page.keyboard.press(mac ? "Meta+p" : "Control+Shift+p");
  await b.page.locator(dialog).waitFor();
  await b.page.locator(input).fill(query);
  await ready(d);
}
async function draft(d: DaemonCase, path: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.waitForFunction(
    (expected) =>
      document.querySelector<HTMLInputElement>('.content-pane input[aria-label="Starts in"]')
        ?.value === expected,
    path,
    { timeout: 15000 },
  );
  expect(await readFile(join(path, "README.md"), "utf8")).toContain(
    "Owned GitHub provider clone fixture",
  );
}
async function clean(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  expect(b.errors).toHaveLength(0);
  await d[Symbol.asyncDispose]();
  expect(d.evidence.terminalsAfterCleanup).toBe("");
  expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
  expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
}

export default [
  scenario("github-picker-provider", {
    tags: ["picker", "github", "clone", "browser", "daemon"],
    timeout: 120000,
  })
    .resource("daemon", () => open("daemon-picker-github", true), { timeout: 90000 })
    .step(
      "Rewrite hint and owner rows in place and clone a described repository through actual ghq",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await show(d, "g");
        await b.page.locator(queryRow("github:")).waitFor();
        await b.page.locator(queryRow("github:")).focus();
        await b.page.keyboard.press("Enter");
        await ready(d);
        expect(await b.page.locator(input).inputValue()).toBe("github:");
        expect(await b.page.locator(dialog).isVisible()).toBe(true);
        await b.page.locator(queryRow("github:Team/")).waitFor();
        const ownerRows = await b.page.locator(dialog).getByRole("option").allTextContents();
        expect(ownerRows.join("\n")).toContain("FixtureUser").toContain("Team");
        await b.page.locator(queryRow("github:Team/")).focus();
        await b.page.keyboard.press("Enter");
        await ready(d);
        expect(await b.page.locator(input).inputValue()).toBe("github:Team/");
        await b.page.locator(input).fill("github:Team/api");
        await ready(d);
        const api = b.page.locator(cloneRow("github.com/Team/api-bridge"));
        await api.waitFor();
        expect(await api.textContent()).toContain("Deterministic API bridge 日本語");
        expect(await b.page.locator(cloneRow("github.com/Team/docs")).count()).toBe(0);
        b.evidence.provider = {
          ownerRows,
          repository: await api.textContent(),
          calls: await calls(d),
        };
        await d.capture("daemon-github-repository-description");
        await api.focus();
        await b.page.keyboard.press("Enter");
        await draft(d, kept(d, "Team", "api-bridge"));
        await show(d, "github:Team/api");
        expect(await b.page.locator(cloneRow("github.com/Team/api-bridge")).count()).toBe(0);
        expect(await b.page.locator(dialog).getByRole("option").count()).toBe(0);
        const logged = await calls(d);
        expect(
          logged.filter(
            (item) => item.phase === "call" && item.args[0] === "repo" && item.args[2] === "Team",
          ),
        ).toHaveLength(1);
        expect(
          logged
            .filter((item) => item.phase === "call")
            .every((item) => item.host === "github.com"),
        ).toBe(true);
        expect(
          logged.filter((item) => item.phase === "wrong-host" || item.phase === "unsupported"),
        ).toHaveLength(0);
        await b.page.locator(input).press("Escape");
        return { path: kept(d, "Team", "api-bridge") };
      },
    )
    .step(
      "Queue fast Enter until the latest gated provider response suppresses a matching local folder",
      async ({ resources: { daemon: d }, previous }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await show(d, "fast-shadow");
        expect(await b.page.locator(dialog).getByRole("option").count()).toBeGreaterThan(0);
        await b.page.locator(input).press("Escape");
        await writeFile(join(d.folder, "gh-block-Slow"), "block\n");
        await show(d, "github:");
        await b.page.locator(input).fill("github:Slow/fast");
        await d.until(async () =>
          (await calls(d)).some((item) => item.phase === "waiting" && item.args[2] === "Slow"),
        );
        const before = b.page.url();
        expect(before).toContain(encodeURIComponent(previous.path));
        expect(await b.page.locator(`${dialog} [role="listbox"]`).getAttribute("aria-busy")).toBe(
          "true",
        );
        await b.page.locator(input).press("Enter");
        expect(b.page.url()).toBe(before);
        expect(await b.page.locator(dialog).isVisible()).toBe(true);
        b.evidence.pendingEnter = {
          before,
          query: await b.page.locator(input).inputValue(),
          calls: await calls(d),
        };
        await d.capture("daemon-github-pending-enter");
        await writeFile(join(d.folder, "gh-allow-Slow"), "allow\n");
        await draft(d, kept(d, "Slow", "fast"));
        expect(b.page.url()).not.toContain("fast-shadow");
        b.evidence.fastEnter = { path: kept(d, "Slow", "fast"), calls: await calls(d) };
        await d.capture("daemon-github-fast-enter-cloned");
        return previous;
      },
    )
    .step(
      "Keep a complete clone address as a visible fallback after the GitHub command times out",
      async ({ resources: { daemon: d }, previous }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await show(d, "github:Timeout/api");
        const fallback = b.page.locator(cloneRow("github.com/Timeout/api"));
        await fallback.waitFor();
        const problem = await b.page.locator(`${dialog} .picker-message`).textContent();
        b.evidence.timeoutFallback = {
          problem,
          choice: await fallback.textContent(),
          calls: await calls(d),
        };
        expect(problem ?? "").toContain("GitHub did not answer in time");
        expect(
          (await calls(d)).filter((item) => item.phase === "waiting" && item.args[2] === "Timeout"),
        ).toHaveLength(1);
        await d.capture("daemon-github-timeout-address-fallback");
        await b.page.locator(input).press("Escape");
        return previous;
      },
    )
    .step(
      "Avoid an uncached owner command entirely when current machine settings disable ghq",
      async ({ resources: { daemon: d }, previous }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        expect(previous.path).not.toBe("");
        const before = await calls(d),
          settings = await readFile(d.settings, "utf8");
        await writeFile(d.settings, settings.replace("ghq = true", "ghq = false"));
        await show(d, "github:NewOwner/api");
        expect(await b.page.locator(dialog).getByRole("option").count()).toBe(0);
        expect(await calls(d)).toEqual(before);
        b.evidence.disabledGhq = { before, after: await calls(d) };
        await b.page.locator(input).press("Escape");
        await clean(d);
      },
    )
    .build(),
  scenario("github-picker-disabled-fallback", {
    tags: ["picker", "github", "browser", "daemon"],
    timeout: 90000,
  })
    .resource("daemon", () => open("daemon-picker-github-disabled", false), { timeout: 90000 })
    .step(
      "Offer no GitHub provider hints while retaining an ordinary explicit ghq clone address",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await show(d, "g");
        expect(await b.page.locator(`${dialog} [role="option"][data-key^="query:"]`).count()).toBe(
          0,
        );
        await b.page.locator(input).fill("github:Team/");
        await ready(d);
        expect(await b.page.locator(dialog).getByRole("option").count()).toBe(0);
        await b.page.locator(input).fill("github.com/Team/api-bridge");
        await ready(d);
        await b.page.locator(cloneRow("github.com/Team/api-bridge")).waitFor();
        expect(await calls(d)).toHaveLength(0);
        b.evidence.fallback = {
          choices: await b.page.locator(dialog).getByRole("option").allTextContents(),
          calls: await calls(d),
        };
        await d.capture("daemon-github-disabled-explicit-clone");
        await b.page.locator(input).press("Escape");
        await clean(d);
      },
    )
    .build(),
  scenario("github-picker-provider-failure-local-enter", {
    tags: ["picker", "github", "browser", "daemon"],
    timeout: 90000,
  })
    .resource(
      "daemon",
      () =>
        DaemonCase.open("daemon-picker-github-provider-gone", {
          prepare: async (d) => {
            await prepare(d);
            const command = [
              "perl",
              fileURLToPath(
                new URL("../crates/extension-host/tests/fake-extension.pl", import.meta.url),
              ),
              `log=${join(d.folder, "gone-extension.log")}`,
              "gone",
            ];
            await writeFile(
              join(d.folder, "failing-extension.toml"),
              `id = "fixture.repository"\nversion = "1.0.0"\nruns = "machine"\n[engines]\nadroit = "^0.1"\n[entry]\ncommand = ${JSON.stringify(command)}\n[[contributes.providers]]\nkind = "repository-search"\nrank = 1000\n`,
            );
          },
          extensions: { "adroit.github": true },
          manifests: (folder) => ({ "fixture.repository": join(folder, "failing-extension.toml") }),
          picker: (folder) => ({ roots: [join(folder, "known", "github:Slow")], ghq: true }),
        }),
      { timeout: 90000 },
    )
    .step(
      "Honor fast Enter on a valid local folder after an unrelated provider exits",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await show(d, "");
        await b.page.locator(dialog).evaluate((node) =>
          node.addEventListener(
            "keydown",
            (event) => {
              if ((event as KeyboardEvent).key === "Enter")
                (window as typeof window & { __pendingLocalEnter?: unknown }).__pendingLocalEnter =
                  {
                    query: node.querySelector<HTMLInputElement>("input")?.value,
                    busy: node.querySelector('[role="listbox"]')?.getAttribute("aria-busy"),
                    href: location.href,
                    options: Array.from(node.querySelectorAll<HTMLElement>('[role="option"]')).map(
                      (option) => option.dataset.key,
                    ),
                  };
            },
            { capture: true },
          ),
        );
        await b.page.locator(input).fill("fast-shadow");
        expect(await b.page.locator(`${dialog} [role="listbox"]`).getAttribute("aria-busy")).toBe(
          "true",
        );
        await b.page.locator(input).press("Enter");
        const pending = await b.page.evaluate(
          () =>
            (window as typeof window & { __pendingLocalEnter?: { busy?: string } })
              .__pendingLocalEnter,
        );
        b.evidence.pendingLocalEnter = pending;
        expect(pending?.busy).toBe("true");
        const cwd = join(d.folder, "known", "github:Slow", "fast-shadow");
        await b.page
          .waitForFunction(
            (expected) =>
              document.querySelector<HTMLInputElement>(
                '.content-pane input[aria-label="Starts in"]',
              )?.value === expected,
            cwd,
            { timeout: 15000 },
          )
          .finally(async () => {
            b.evidence.providerFailure = {
              cwd,
              log: await readFile(join(d.folder, "gone-extension.log"), "utf8").catch(() => ""),
              calls: await calls(d),
            };
          });
        const log = await readFile(join(d.folder, "gone-extension.log"), "utf8");
        b.evidence.providerFailure = { cwd, log, calls: await calls(d) };
        expect(log).toContain("provide");
        expect(
          await b.page.locator('.content-pane input[aria-label="Starts in"]').inputValue(),
        ).toBe(cwd);
        await d.capture("daemon-github-provider-failure-local-enter");
        await clean(d);
      },
    )
    .build(),
];
