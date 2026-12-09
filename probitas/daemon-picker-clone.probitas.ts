import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const execute = promisify(execFile);
const dialog = "dialog.command-picker";
const search = `${dialog} input[aria-label="Find a session or folder"]`;
const view = ".content-pane .terminal-screen";
const target = (name: string) => `github.com/adroit-e2e/${name}`;
const clone = (name: string) =>
  `${dialog} [role="option"][data-key=${JSON.stringify(`clone:${target(name)}`)}]`;
const kept = (d: DaemonCase, name: string) => join(d.folder, "ghq", target(name));
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
async function prepare(d: DaemonCase) {
  const source = join(d.folder, "source.git");
  await execute(
    "jj",
    [
      "--config",
      'user.name="Clone fixture"',
      "--config",
      'user.email="fixture@example.invalid"',
      "git",
      "init",
      "--colocate",
      source,
    ],
    { env: d.env },
  );
  const jj = (args: string[]) =>
    execute(
      "jj",
      [
        "-R",
        source,
        "--config",
        'user.name="Clone fixture"',
        "--config",
        'user.email="fixture@example.invalid"',
        ...args,
      ],
      { env: d.env },
    );
  await jj(["describe", "-m", "test: provide anonymous clone content"]);
  await writeFile(join(source, "README.md"), "Owned anonymous clone fixture. 日本語\n");
  await jj(["new", "-m", "test: leave the clone fixture ready"]);
  await jj(["bookmark", "create", "main", "-r", "@-"]);
  const remotes = join(d.folder, "remotes");
  await mkdir(remotes);
  for (const name of ["success", "shell", "editor", "background"]) {
    await symlink(source, join(remotes, name));
    await symlink(source, join(remotes, `${name}.git`));
  }
  const hook = join(d.folder, "pack-hook.sh");
  await writeFile(
    hook,
    `#!/bin/sh\nprintf '%s\\n' ADROIT_CLONE_TRANSFER_WAIT >&2\n: > ${shellQuote(join(d.folder, "transfer-started"))}\nwhile [ ! -f ${shellQuote(join(d.folder, "allow-transfer"))} ]; do sleep 0.02; done\nexec "$@"\n`,
  );
  await chmod(hook, 0o700);
  const config = join(d.folder, "gitconfig");
  await writeFile(
    config,
    `[url "${pathToFileURL(remotes).href}/"]\n  insteadOf = https://github.com/adroit-e2e/\n[protocol "file"]\n  allow = always\n[credential]\n  helper =\n[uploadpack]\n  packObjectsHook = ${JSON.stringify(hook)}\n`,
  );
  Object.assign(d.env, {
    GHQ_ROOT: join(d.folder, "ghq"),
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "0",
  });
  await mkdir(join(d.folder, "known", "github.com", "adroit-e2e", "success-folder"), {
    recursive: true,
  });
}
const open = (name: string) =>
  DaemonCase.open(name, {
    prepare,
    picker: (folder) => ({ roots: [join(folder, "known", "github.com", "adroit-e2e")], ghq: true }),
  });
async function show(d: DaemonCase, name: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  const mac = await b.page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
  await b.page.keyboard.press(mac ? "Meta+p" : "Control+Shift+p");
  await b.page.locator(dialog).waitFor();
  await b.page.locator(search).fill(target(name));
  await b.page.locator(`${dialog} [role="listbox"][aria-busy="false"]`).waitFor({ timeout: 15000 });
}
async function begin(d: DaemonCase, name: string, key = "Enter") {
  const b = d.browser as NonNullable<typeof d.browser>;
  await rm(join(d.folder, "allow-transfer"), { force: true });
  await rm(join(d.folder, "transfer-started"), { force: true });
  await show(d, name);
  await b.page.locator(clone(name)).waitFor();
  await b.page.locator(clone(name)).focus();
  await b.page.keyboard.press(key);
  await b.page.waitForURL(/#\/terminal\/[a-f0-9]{32}$/);
  await b.page.locator(`${view} .term-view[data-state="connected"]`).waitFor();
  await d.until(async () =>
    readFile(join(d.folder, "transfer-started"), "utf8").then(
      () => true,
      () => false,
    ),
  );
  await b.page
    .locator(`${view} [data-row]`)
    .filter({ hasText: "ADROIT_CLONE_TRANSFER_WAIT" })
    .waitFor();
  const id = await b.page.locator(view).getAttribute("data-terminal-id");
  b.evidence[`clone-${name}`] = {
    id,
    target: target(name),
    rows: await b.page.locator(`${view} [data-row]`).allTextContents(),
  };
  await d.capture(`daemon-clone-${name}-running`);
  return id;
}
async function allow(d: DaemonCase) {
  await writeFile(join(d.folder, "allow-transfer"), "allow\n");
}
async function draft(d: DaemonCase, path: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.waitForFunction(
    (wanted) =>
      document.querySelector<HTMLInputElement>('.content-pane input[aria-label="Starts in"]')
        ?.value === wanted,
    path,
    { timeout: 15000 },
  );
  expect(await b.page.locator('.content-pane input[aria-label="Starts in"]').inputValue()).toBe(
    path,
  );
}
async function visibleOutput(d: DaemonCase, marker: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.waitForFunction(
    (expected) =>
      Array.from(document.querySelectorAll(".content-pane .terminal-screen [data-row]"))
        .map((row) => row.textContent ?? "")
        .join("")
        .includes(expected),
    marker,
    { timeout: 15000 },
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
  scenario("picker-real-ghq-clone", {
    tags: ["picker", "clone", "terminal", "browser", "daemon"],
    timeout: 180000,
  })
    .resource("daemon", () => open("daemon-picker-clone"), { timeout: 90000 })
    .step(
      "Place the clone offer after known folders and keep the real interactive clone output",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        const ghq = (await execute("ghq", ["--version"], { env: d.env })).stdout.trim();
        expect(ghq).toContain("ghq");
        await show(d, "success");
        await b.page.locator(clone("success")).waitFor();
        const keys = await b.page
          .locator(dialog)
          .getByRole("option")
          .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.key));
        expect(keys.at(-1)).toBe(`clone:${target("success")}`);
        expect(keys[0]).toBe(
          `folder:${join(d.folder, "known", "github.com", "adroit-e2e", "success-folder")}`,
        );
        b.evidence.offer = { ghq, keys };
        await d.capture("daemon-clone-offer-order");
        await b.page.locator(search).press("Escape");
        const id = await begin(d, "success");
        await allow(d);
        await draft(d, kept(d, "success"));
        expect(await readFile(join(kept(d, "success"), "README.md"), "utf8")).toContain(
          "Owned anonymous clone fixture",
        );
        const before = await d.list();
        await show(d, "success");
        await b.page
          .locator(
            `${dialog} [role="option"][data-key=${JSON.stringify(`folder:${kept(d, "success")}`)}]`,
          )
          .waitFor();
        expect(await b.page.locator(clone("success")).count()).toBe(0);
        await b.page.locator(search).press("Escape");
        expect(await d.list()).toBe(before);
        b.evidence.kept = { id, path: kept(d, "success") };
        return { id };
      },
    )
    .step(
      "Keep the user's chosen terminal focused when a background clone finishes",
      async ({ resources: { daemon: d }, previous }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        expect(previous.id).not.toBeNull();
        await begin(d, "background");
        await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
        await b.page
          .locator(`${view}[data-terminal-id="${d.seed}"] .term-view[data-state="connected"]`)
          .waitFor();
        const chosen = b.page.url();
        await allow(d);
        await b.page.locator(".clone-notice").waitFor({ state: "hidden", timeout: 15000 });
        expect(b.page.url()).toBe(chosen);
        expect(await readFile(join(kept(d, "background"), "README.md"), "utf8")).toContain(
          "Owned anonymous clone fixture",
        );
        b.evidence.background = { chosen, current: b.page.url(), path: kept(d, "background") };
        return previous;
      },
    )
    .step(
      "Complete fresh clones before opening actual shell and Neovim in each kept cwd",
      async ({ resources: { daemon: d }, previous }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        expect(previous.id).not.toBeNull();
        const shellClone = await begin(d, "shell", "Control+s");
        await allow(d);
        await b.page.waitForFunction(
          (old) =>
            document
              .querySelector(".content-pane .terminal-screen")
              ?.getAttribute("data-terminal-id") !== old,
          shellClone,
          { timeout: 15000 },
        );
        await b.page.locator(`${view} .term-view[data-state="connected"]`).waitFor();
        await b.page.locator(`${view} textarea`).focus();
        await b.page.keyboard.type("printf '\\nCLONED_SHELL_CWD=%s\\n' \"$PWD\"");
        await b.page.keyboard.press("Enter");
        await visibleOutput(d, `CLONED_SHELL_CWD=${kept(d, "shell")}`);
        await d.capture("daemon-clone-shell-cwd");
        const nvim = (await execute("nvim", ["--version"], { env: d.env })).stdout.split("\n")[0];
        expect(nvim).toContain("NVIM");
        const editorClone = await begin(d, "editor", "Control+e");
        await allow(d);
        await b.page.waitForFunction(
          (old) =>
            document
              .querySelector(".content-pane .terminal-screen")
              ?.getAttribute("data-terminal-id") !== old,
          editorClone,
          { timeout: 15000 },
        );
        await b.page.locator(`${view} .term-view[data-state="connected"]`).waitFor();
        await b.page.locator(`${view} textarea`).focus();
        await b.page.keyboard.press("Escape");
        await b.page.keyboard.type(":echo 'CLONED_NVIM_CWD=' . getcwd()");
        await b.page.keyboard.press("Enter");
        await visibleOutput(d, `CLONED_NVIM_CWD=${kept(d, "editor")}`);
        b.evidence.commands = { nvim, shell: kept(d, "shell"), editor: kept(d, "editor") };
        await d.capture("daemon-clone-neovim-cwd");
        await b.page.keyboard.press("Escape");
        await b.page.keyboard.type(":qa!");
        await b.page.keyboard.press("Enter");
        await clean(d);
      },
    )
    .build(),
  scenario("picker-clone-failure-and-disabled", {
    tags: ["picker", "clone", "browser", "daemon"],
    timeout: 120000,
  })
    .resource("daemon", () => open("daemon-picker-clone-failure"), { timeout: 90000 })
    .step(
      "Keep a failed real clone's terminal and notice instead of opening a new conversation",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await show(d, "missing");
        await b.page.locator(clone("missing")).waitFor();
        await b.page.locator(clone("missing")).focus();
        await b.page.keyboard.press("Enter");
        await b.page.waitForURL(/#\/terminal\/[a-f0-9]{32}$/);
        await b.page.locator(`${view} .term-view[data-state="connected"]`).waitFor();
        await b.page
          .locator(".clone-notice")
          .getByText("The clone ended without a repository. Its output remains in the terminal.", {
            exact: true,
          })
          .waitFor();
        const url = b.page.url(),
          id = await b.page.locator(view).getAttribute("data-terminal-id");
        expect(await b.page.locator('.content-pane input[aria-label="Starts in"]').count()).toBe(0);
        const rows = await b.page.locator(`${view} [data-row]`).allTextContents();
        expect(rows.join("\n")).toContain("fatal");
        await b.page
          .locator(`${view} [data-row]`)
          .filter({ hasText: /Clone failed \(exit \d+\)/ })
          .waitFor();
        const listed = await d.list();
        expect(listed.split("\n").find((line) => line.startsWith(`${id}  `)) ?? "").toMatch(
          /running/,
        );
        b.evidence.failed = { url, id, rows, listed };
        await d.capture("daemon-clone-failure-retained");
        return { url, id };
      },
    )
    .step(
      "Remove clone offers immediately when the same owned machine settings disable ghq",
      async ({ resources: { daemon: d }, previous }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        expect(b.page.url()).toBe(previous.url);
        const settings = await readFile(d.settings, "utf8");
        await writeFile(d.settings, settings.replace("ghq = true", "ghq = false"));
        await show(d, "success");
        await b.page.locator(`${dialog} [role="option"][data-key^="folder:"]`).waitFor();
        // The settled listbox includes both the current sources and repository lookup.
        expect(await b.page.locator(`${dialog} [role="option"][data-key^="clone:"]`).count()).toBe(
          0,
        );
        b.evidence.disabled = {
          options: await b.page.locator(dialog).getByRole("option").allTextContents(),
        };
        await d.capture("daemon-clone-disabled");
        await b.page.locator(search).press("Escape");
        expect(b.page.url()).toBe(previous.url);
        await clean(d);
      },
    )
    .build(),
];
