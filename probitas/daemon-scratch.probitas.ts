import { execFile } from "node:child_process";
import { access, chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const execute = promisify(execFile);
const fixture = fileURLToPath(new URL("./scratch-agent.pl", import.meta.url));
const picker = "dialog.command-picker";
const search = `${picker} input[aria-label="Find a session or folder"]`;
const scratch = `${picker} [role="option"][data-key="scratch"]`;
const area = ".content-pane .draft-input";
const where = '.content-pane input[aria-label="Starts in"]';
const terminal = ".content-pane .terminal-screen";
const defaultPath = (d: DaemonCase) => join(d.folder, "data", "adroit-next", "scratch");
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
type Event = {
  phase: string;
  pid: number;
  cwd: string;
  requested?: string;
  prompt?: { type: string; text?: string }[];
};
async function events(d: DaemonCase): Promise<Event[]> {
  return (await readFile(join(d.folder, "scratch-events.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
const text = (event: Event) =>
  event.prompt
    ?.filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("\n") ?? "";
function open(name: string, custom = false) {
  return DaemonCase.open(name, {
    prepare: async (d) => {
      Object.assign(d.env, { XDG_DATA_HOME: join(d.folder, "data") });
      if (custom) {
        const folder = join(d.folder, "existing-scratch");
        await mkdir(folder, { mode: 0o750 });
        await chmod(folder, 0o750);
        await writeFile(join(folder, "sentinel"), "Preserve this existing folder.\n");
      }
    },
    scratchDir: custom ? (folder) => join(folder, "existing-scratch") : undefined,
    agent: {
      name: "scratch-test",
      acpSdk: "5.6.1",
      command: (folder) => ["perl", fixture, join(folder, "scratch-events.jsonl")],
    },
    picker: (folder) => ({ roots: [join(folder, "worktree")], ghq: false }),
  });
}
async function menu(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  const mac = await b.page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
  await b.page.keyboard.press(mac ? "Meta+p" : "Control+Shift+p");
  await b.page.locator(picker).waitFor();
  await b.page.locator(search).fill("scratch");
  await b.page.locator(`${picker} [role="listbox"][aria-busy="false"]`).waitFor();
  await b.page.locator(scratch).waitFor();
}
async function draft(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await menu(d);
  await b.page.locator(scratch).focus();
  await b.page.keyboard.press("Enter");
  await b.page.locator(picker).waitFor({ state: "hidden" });
  await b.page.locator(area).waitFor();
  await b.page.waitForFunction(
    () =>
      document.querySelector<HTMLInputElement>('.content-pane input[aria-label="Starts in"]')
        ?.value === "",
    undefined,
    { timeout: 10000 },
  );
  expect(new URL(b.page.url()).hash).toBe("#/new");
  expect(
    await b.page.locator('.content-pane select[aria-label="Agent setup"]:visible').inputValue(),
  ).toBe("scratch-test");
}
async function setting(d: DaemonCase, value: string) {
  const original = await readFile(d.settings, "utf8");
  await writeFile(
    d.settings,
    `scratch_dir = ${JSON.stringify(value)}\n${original.replace(/^scratch_dir\s*=.*\n?/m, "")}`,
  );
}
async function submitted(d: DaemonCase, prompt: string, cwd: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
  await d.until(async () =>
    (await events(d)).some((event) => event.phase === "prompt" && text(event) === prompt),
  );
  const id = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
  const record = JSON.parse(await readFile(join(d.state, "sessions", `${id}.json`), "utf8")) as {
    cwd: string;
  };
  const actual = (await events(d)).find(
    (event) => event.phase === "prompt" && text(event) === prompt,
  ) as Event;
  b.evidence[`session-${id}`] = { recordCwd: record.cwd, received: actual };
  expect(record.cwd).toBe(cwd);
  expect(actual.cwd).toBe(cwd);
  expect(text(actual)).toBe(prompt);
  expect(b.errors).toHaveLength(0);
  return { id };
}
async function visible(d: DaemonCase, marker: string) {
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
const test = (name: string, custom = false) =>
  scenario(`scratch-${name}`, {
    tags: ["scratch", "session", "terminal", "browser", "daemon"],
    timeout: 120000,
  }).resource("daemon", () => open(`daemon-scratch-${name}`, custom), { timeout: 90000 });

export default [
  test("default-session")
    .step(
      "Open a bare scratch draft without creating a directory, then start a real ACP session there",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>,
          path = defaultPath(d);
        expect(await exists(path)).toBe(false);
        await menu(d);
        expect(
          await b.page.locator(picker).getByRole("option").first().getAttribute("data-key"),
        ).toBe("scratch");
        await b.page.locator(search).press("Escape");
        await draft(d);
        expect(await exists(path)).toBe(false);
        expect(await b.page.locator(where).getAttribute("placeholder")).toBe("Scratch");
        expect(
          await b.page
            .locator(".content-pane")
            .getByLabel("New worktree", { exact: true })
            .isDisabled(),
        ).toBe(true);
        expect(await b.page.locator(area).evaluate((node) => document.activeElement === node)).toBe(
          true,
        );
        const prompt = "Default scratch first prompt 日本語";
        await b.page.locator(area).fill(prompt);
        await d.capture("daemon-scratch-default-uncreated");
        await b.page.getByRole("button", { name: "Start the session", exact: true }).click();
        await submitted(d, prompt, path);
        expect((await stat(path)).mode & 0o777).toBe(0o700);
        await draft(d);
        expect(await b.page.locator(area).inputValue()).toBe("");
        expect(await b.page.locator(where).inputValue()).toBe("");
        await d.capture("daemon-scratch-default-next-empty");
        await clean(d);
      },
    )
    .build(),
  test("live-setting-and-draft")
    .step(
      "Use current scratch settings on Send and preserve text edited while that request is pending",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await draft(d);
        const cachedText = "Cached scratch keeps unsent text 日本語";
        await b.page.locator(area).fill(cachedText);
        await b.page.locator(where).focus();
        expect(
          await b.page.locator(where).evaluate((node) => document.activeElement === node),
        ).toBe(true);
        const before = b.page.url();
        await draft(d);
        const cachedFocus = await b.page.locator(area).evaluate((node) => ({
          focused: document.activeElement === node,
          activeTag: document.activeElement?.tagName,
          value: (node as HTMLTextAreaElement).value,
        }));
        b.evidence.cachedScratchFocus = { before, after: b.page.url(), ...cachedFocus };
        await d.capture("daemon-scratch-cached-focus");
        expect(b.page.url()).toBe(before);
        expect(cachedFocus.focused).toBe(true);
        expect(cachedFocus.value).toBe(cachedText);
        expect(await exists(defaultPath(d))).toBe(false);
        const path = join(d.folder, "live-scratch"),
          prompt = "Submitted scratch original",
          newer = "Newer unsent scratch 日本語";
        expect(await exists(path)).toBe(false);
        await setting(d, path);
        await b.page.locator(area).fill(prompt);
        const edited = await b.page.locator(area).evaluate((node, newer) => {
          const value = node as HTMLTextAreaElement;
          (
            window as typeof window & { __scratchSubmitted?: HTMLTextAreaElement }
          ).__scratchSubmitted = value;
          value
            .closest(".content-pane")
            ?.querySelector<HTMLButtonElement>('button[aria-label="Start the session"]')
            ?.click();
          value.value = newer;
          value.dispatchEvent(new Event("input", { bubbles: true }));
          return { disabled: value.disabled, readOnly: value.readOnly };
        }, newer);
        await submitted(d, prompt, path);
        expect((await stat(path)).mode & 0o777).toBe(0o700);
        const retained = await b.page.evaluate(
          () =>
            (window as typeof window & { __scratchSubmitted?: HTMLTextAreaElement })
              .__scratchSubmitted?.value,
        );
        b.evidence.editedDuringSend = { prompt, newer, retained, edited };
        expect(retained).toBe(newer);
        await draft(d);
        expect(await b.page.locator(area).inputValue()).toBe(newer);
        return { path };
      },
    )
    .step(
      "Treat an explicit project as an override and leave the newly configured scratch path uncreated",
      async ({ resources: { daemon: d }, previous }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        expect(await exists(previous.path)).toBe(true);
        const unused = join(d.folder, "unused-scratch");
        await setting(d, unused);
        await b.page.locator(where).fill(d.worktree);
        await b.page.locator(where).press("Tab");
        expect(
          await b.page
            .locator(".content-pane")
            .getByLabel("New worktree", { exact: true })
            .isEnabled(),
        ).toBe(true);
        const prompt = "Explicit project avoids scratch";
        await b.page.locator(area).fill(prompt);
        await b.page.getByRole("button", { name: "Start the session", exact: true }).click();
        await submitted(d, prompt, d.worktree);
        expect(await exists(unused)).toBe(false);
        expect(await exists(defaultPath(d))).toBe(false);
        await draft(d);
        expect(await b.page.locator(where).inputValue()).toBe("");
        expect(await b.page.locator(area).inputValue()).toBe("");
        await clean(d);
      },
    )
    .build(),
  test("terminals-and-invalid-setting", true)
    .step(
      "Open actual scratch shell and Neovim without changing an existing custom directory",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>,
          path = join(d.folder, "existing-scratch");
        await menu(d);
        await b.page.locator(scratch).focus();
        await b.page.keyboard.press("Control+s");
        await b.page.waitForURL(/#\/terminal\/[a-f0-9]{32}$/);
        await b.page.locator(`${terminal} .term-view[data-state="connected"]`).waitFor();
        await b.page.locator(`${terminal} textarea`).focus();
        await b.page.keyboard.type("printf '\\nSCRATCH_SHELL_CWD=%s\\n' \"$PWD\"");
        await b.page.keyboard.press("Enter");
        await visible(d, `SCRATCH_SHELL_CWD=${path}`);
        await d.capture("daemon-scratch-shell-cwd");
        const old = b.page.url();
        const nvim = (await execute("nvim", ["--version"])).stdout.split("\n")[0];
        expect(nvim).toContain("NVIM");
        await menu(d);
        await b.page.locator(scratch).focus();
        await b.page.keyboard.press("Control+e");
        await b.page.waitForURL(
          (url) => url.href !== old && /#\/terminal\/[a-f0-9]{32}$/.test(url.href),
        );
        await b.page.locator(`${terminal} .term-view[data-state="connected"]`).waitFor();
        await b.page.locator(`${terminal} textarea`).focus();
        await b.page.keyboard.press("Escape");
        await b.page.keyboard.type(":echo 'SCRATCH_NVIM_CWD=' . getcwd()");
        await b.page.keyboard.press("Enter");
        await visible(d, `SCRATCH_NVIM_CWD=${path}`);
        await d.capture("daemon-scratch-neovim-cwd");
        expect((await stat(path)).mode & 0o777).toBe(0o750);
        expect(await readFile(join(path, "sentinel"), "utf8")).toBe(
          "Preserve this existing folder.\n",
        );
        b.evidence.existingCustom = { path, nvim, mode: (await stat(path)).mode & 0o777 };
        await b.page.keyboard.press("Escape");
        await b.page.keyboard.type(":qa!");
        await b.page.keyboard.press("Enter");
        return { path };
      },
    )
    .step(
      "Refuse invalid relative scratch settings while retaining the draft and picker instead of falling back",
      async ({ resources: { daemon: d }, previous }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        expect(await exists(previous.path)).toBe(true);
        await draft(d);
        const prompt = "Invalid scratch must retain this draft";
        await b.page.locator(area).fill(prompt);
        await setting(d, "relative-scratch");
        await b.page.getByRole("button", { name: "Start the session", exact: true }).click();
        await b.page
          .locator('.content-pane [role="alert"]')
          .filter({ hasText: /scratch_dir/ })
          .waitFor();
        expect(await b.page.locator(area).inputValue()).toBe(prompt);
        expect(await b.page.locator(where).inputValue()).toBe("");
        expect(await exists(defaultPath(d))).toBe(false);
        expect((await events(d)).filter((event) => event.phase === "new")).toHaveLength(0);
        const before = (await d.list())
          .split("\n")
          .filter(Boolean)
          .map((line) => line.split(/\s+/)[0])
          .sort();
        await menu(d);
        await b.page.locator(scratch).focus();
        await b.page.keyboard.press("Control+s");
        await b.page
          .locator(`${picker} .picker-message`)
          .filter({ hasText: /scratch_dir/ })
          .waitFor();
        expect(await b.page.locator(picker).isVisible()).toBe(true);
        expect(await b.page.locator(area).inputValue()).toBe(prompt);
        const after = (await d.list())
          .split("\n")
          .filter(Boolean)
          .map((line) => line.split(/\s+/)[0])
          .sort();
        expect(after).toEqual(before);
        b.evidence.invalid = {
          before,
          after,
          problem: await b.page.locator(`${picker} .picker-message`).textContent(),
        };
        await d.capture("daemon-scratch-invalid-retained");
        await b.page.locator(search).press("Escape");
        await clean(d);
      },
    )
    .build(),
];
