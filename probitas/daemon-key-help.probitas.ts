import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import type { Locator } from "playwright";
import { DaemonCase } from "./daemon.ts";

const fixture = fileURLToPath(new URL("./peer-queue-agent.pl", import.meta.url));
const draft = "Unsent key help draft 日本語\n  preserve this indentation\n最後の行  ";
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
type Native = { phase: string; turn?: number; prompt?: { type: string; text?: string }[] };
async function native(d: DaemonCase): Promise<Native[]> {
  return (await readFile(join(d.folder, "key-help-agent.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function focused(locator: Locator): Promise<boolean> {
  return locator.evaluate(
    (node) => (node.getRootNode() as Document | ShadowRoot).activeElement === node,
  );
}
async function help(
  d: DaemonCase,
  context: "tree" | "composer" | "terminal",
  close: "Escape" | "Close" | "q" | "F1",
) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.keyboard.press("F1");
  const dialog = b.page.getByRole("dialog", { name: "Keyboard Shortcuts", exact: true });
  await dialog.waitFor({ state: "visible", timeout: 5000 });
  await dialog.getByRole("heading", { name: "Keyboard Shortcuts", exact: true }).waitFor();
  const global = dialog
    .locator(".keys-help-group")
    .filter({ has: b.page.locator(".keys-help-title", { hasText: /^Global$/ }) });
  const ownKey = global.locator(".keys-help-row").filter({ hasText: "Show the key list" });
  expect(await ownKey.locator("kbd").allTextContents()).toEqual(["F1"]);
  const split = global.locator(".keys-help-row").filter({ hasText: "Split the pane below" });
  expect(await split.locator("kbd").allTextContents()).toEqual(["Ctrl+q", "s"]);
  if (context === "composer") {
    const titles = await dialog.locator(".keys-help-title").allTextContents();
    expect(titles[0]).toBe("Prompt");
    expect(titles[1]).toBe("Global");
    expect(await dialog.locator(".keys-help-group.here .keys-help-title").textContent()).toBe(
      "Prompt",
    );
    b.evidence.promptAreaBeforeGlobal = true;
  }
  await d.capture(`daemon-key-help-${context}-${close.toLowerCase()}`);
  if (close !== "Close") await b.page.keyboard.press(close);
  else await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await dialog.waitFor({ state: "detached", timeout: 5000 });
}
export default scenario("f1-key-help-preserves-tree-composer-and-native-terminal-input", {
  tags: ["key-help", "keyboard", "session", "terminal", "browser", "daemon"],
  timeout: 180000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-key-help", {
        agent: {
          name: "key-help-test",
          acpSdk: "5.6.1",
          command: (folder) => ["perl", fixture, join(folder, "key-help-agent.jsonl"), folder],
        },
        picker: () => ({ roots: [], ghq: false }),
      }),
    { timeout: 90000 },
  )
  .step(
    "Open the actual key list from each input area without sending a prompt or terminal key bytes",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const tree = b.page
        .locator(`.sidebar .list-row.terminal[data-key="terminal:${d.seed}"]`)
        .first();
      await tree.waitFor({ state: "visible", timeout: 15000 });
      await tree.focus();
      expect(await focused(tree)).toBe(true);
      await help(d, "tree", "Escape");
      expect(await focused(tree)).toBe(true);
      b.evidence.tree = { key: `terminal:${d.seed}`, focusRestored: true };
      await b.page.evaluate((cwd) => {
        location.hash = `#/new/${encodeURIComponent(cwd)}`;
      }, d.worktree);
      await b.page.locator(".content-pane .draft-input").fill("KEY_HELP_SESSION_READY 日本語");
      await b.page
        .locator(".content-pane")
        .getByRole("button", { name: "Start the session", exact: true })
        .click();
      await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
      const session = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
      await d.until(async () =>
        (await native(d)).some((event) => event.phase === "finished" && event.turn === 1),
      );
      const composer = b.page.locator(".content-pane adroit-chat textarea");
      await composer.waitFor();
      await composer.fill(draft);
      await composer.focus();
      expect(await focused(composer)).toBe(true);
      const before = (await native(d)).filter((event) => event.phase === "received");
      expect(before).toHaveLength(1);
      await help(d, "composer", "Close");
      await help(d, "composer", "q");
      await help(d, "composer", "F1");
      expect(await focused(composer)).toBe(true);
      expect(await composer.inputValue()).toBe(draft);
      expect(new URL(b.page.url()).hash).toBe(`#/session/${session}`);
      expect((await native(d)).filter((event) => event.phase === "received")).toEqual(before);
      b.evidence.composer = {
        session,
        draft: await composer.inputValue(),
        focusRestored: true,
        noPromptSent: true,
      };
      await b.page
        .locator(`.sidebar .list-row.terminal[data-key="terminal:${d.seed}"]`)
        .first()
        .click();
      const terminal = b.page.locator(
        `.content-pane .terminal-screen[data-terminal-id="${d.seed}"]`,
      );
      await terminal.locator('.term-view[data-state="connected"]').waitFor({ timeout: 15000 });
      const terminalInput = terminal.locator('textarea[aria-label="Terminal input"]');
      await terminalInput.focus();
      const bytesPath = join(d.folder, "native-key-bytes.bin");
      const command = `stty -echo -icanon min 1 time 0; printf 'KEY_HELP_RAW_READY\\n'; dd bs=1 of=${shellQuote(bytesPath)} status=none; stty sane`;
      await b.page.keyboard.type(command);
      await b.page.keyboard.press("Enter");
      await b.page.waitForFunction(
        () =>
          Array.from(document.querySelectorAll(".content-pane .terminal-screen [data-row]")).some(
            (row) => row.textContent?.trim() === "KEY_HELP_RAW_READY",
          ),
        undefined,
        { timeout: 15000 },
      );
      await b.page.keyboard.type("x");
      await d.until(
        async () =>
          (await readFile(bytesPath).catch(() => Buffer.alloc(0))).toString("hex") === "78",
      );
      expect(await focused(terminalInput)).toBe(true);
      await help(d, "terminal", "Escape");
      expect(await focused(terminalInput)).toBe(true);
      await b.page.keyboard.type("z");
      await d.until(async () => (await readFile(bytesPath)).includes(Buffer.from("z")));
      const actualBytes = (await readFile(bytesPath)).toString("hex");
      expect(actualBytes).toBe("787a");
      expect((await native(d)).filter((event) => event.phase === "received")).toEqual(before);
      b.evidence.terminal = {
        id: d.seed,
        ready: true,
        focusRestored: true,
        inputBarrierHex: actualBytes,
        noF1Bytes: true,
      };
      await d.capture("daemon-key-help-native-input-preserved");
      await d.terminal("stop", [d.seed]);
      await b.page.locator(`.sidebar [data-key="session:${session}"]`).first().click();
      await composer.waitFor();
      expect(await composer.inputValue()).toBe(draft);
      b.evidence.native = await native(d);
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
