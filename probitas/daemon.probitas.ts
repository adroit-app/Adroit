import { expect, scenario } from "@probitas-test/probitas";
import type { Page } from "playwright";
import { DaemonCase } from "./daemon.ts";

const input = '.terminal-screen textarea[aria-label="Terminal input"]';
const logical =
  "WRAP: This is one long logical shell output line with 日本語 and café. It must survive browser attachment changes without adding a newline at soft wraps. END_WRAP";
async function screenLines(page: Page): Promise<string[]> {
  return page.locator(".terminal-screen .term-dom [data-row]").allTextContents();
}
async function lineStarting(page: Page, prefix: string): Promise<string> {
  await page.waitForFunction(
    (start) =>
      Array.from(document.querySelectorAll(".terminal-screen .term-dom [data-row]")).some((row) =>
        row.textContent?.startsWith(start),
      ),
    prefix,
    { timeout: 20000 },
  );
  return (await screenLines(page)).find((line) => line.startsWith(prefix))?.trimEnd() ?? "";
}

export default scenario("daemon-shell-lifecycle", {
  tags: ["terminal", "browser", "daemon"],
  timeout: 240000,
})
  .resource("daemon", () => DaemonCase.open(), { timeout: 180000 })
  .step(
    "Start a real shell through its worktree terminal group",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const target = b.page.locator(`.list-row.group[data-terminal-cwd="${d.worktree}"]`).first();
      await target.getByRole("button", { name: "Open shell here", exact: true }).click();
      await b.page.waitForURL(/#\/terminal\/[a-f0-9]{32}$/);
      const id = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
      expect(id)
        .toMatch(/^[a-f0-9]{32}$/)
        .not.toBe(d.seed);
      await b.page.locator(".terminal-screen .term-view[data-state='connected']").waitFor();
      expect(await d.list())
        .toContain(id)
        .toContain(d.seed);
      expect(b.errors).toHaveLength(0);
      d.evidence.uiTerminal = id;
      return { id };
    },
  )
  .step(
    "Show terminal-specific hints and move between panes without sending navigation keys",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.locator(input).focus();
      const mode = await b.page.locator(".mode-chip").textContent();
      const hints = await b.page.locator(".footer .kbd-hint").allTextContents();
      b.evidence.terminalKeys = { initialMode: mode, initialHints: hints };
      expect(mode).toBe("TERMINAL");
      expect(hints.join(" "))
        .not.toMatch(/\bsend\b/)
        .not.toMatch(/Esc\s+leave/);
      await b.page.keyboard.press("Control+q");
      await b.page.keyboard.press("h");
      const sidebarFocused = await b.page.evaluate(() =>
        Boolean(document.activeElement?.closest(".sidebar")),
      );
      expect(sidebarFocused).toBe(true);
      await b.page.keyboard.press("Control+q");
      await b.page.keyboard.press("l");
      const centerFocused = await b.page.evaluate(() =>
        Boolean(document.activeElement?.closest(".center-panel")),
      );
      expect(centerFocused).toBe(true);
      await b.page.keyboard.press("i");
      const inputFocused = await b.page
        .locator(input)
        .evaluate((node) => document.activeElement === node);
      expect(inputFocused).toBe(true);
      expect(await b.page.locator(".mode-chip").textContent()).toBe("TERMINAL");
      b.evidence.terminalKeys = {
        initialMode: mode,
        initialHints: hints,
        sidebarFocused,
        centerFocused,
        inputFocused,
      };
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Type printf into the actual shell and copy Japanese colored wrapped output",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.locator(input).focus();
      const japanese = "日本語";
      const command = String.raw`printf '\033[2J\033[H\033[36mREADY:${japanese}\033[0m\nKEEP_PID=%s\nKEEP_CWD=%s\n' "$$" "$PWD"; printf '%s\n' '${logical}'`;
      b.evidence.typedCommand = command;
      await b.page.keyboard.type(command);
      await b.page.keyboard.press("Enter");
      expect(await lineStarting(b.page, "READY:日本語")).toBe("READY:日本語");
      const pid = Number((await lineStarting(b.page, "KEEP_PID=")).slice("KEEP_PID=".length));
      expect(pid).toBeGreaterThan(0);
      expect(await lineStarting(b.page, "KEEP_CWD=")).toBe(`KEEP_CWD=${d.worktree}`);
      const colors = await b.page.locator(".terminal-screen .term-dom").evaluate((root) => {
        const spans = Array.from(root.querySelectorAll("span"));
        const color = (prefix: string) =>
          spans.find((span) => span.textContent?.startsWith(prefix))?.style.color;
        return { ansi: color("READY:"), plain: color("KEEP_PID=") };
      });
      expect(colors.ansi).toBeDefined().not.toBe(colors.plain);
      expect(colors.plain).toBeDefined();
      await b.page.waitForFunction(() =>
        Array.from(document.querySelectorAll(".terminal-screen .term-dom [data-row]")).some((row) =>
          row.textContent?.includes("END_WRAP"),
        ),
      );
      const readyRow = b.page
        .locator(".terminal-screen .term-dom [data-row]")
        .filter({ hasText: /^READY:日本語/ })
        .first();
      const bounds = await readyRow.boundingBox();
      expect(bounds).not.toBeNull();
      const box = bounds as NonNullable<typeof bounds>;
      await b.page.mouse.move(box.x + 1, box.y + box.height / 2);
      await b.page.mouse.down();
      await b.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
        steps: 20,
      });
      await b.page.mouse.up();
      const pointerCopy = await b.page.evaluate(() => {
        const selected = document.getSelection()?.toString() ?? "";
        const clipboardData = new DataTransfer();
        const event = new ClipboardEvent("copy", {
          cancelable: true,
          clipboardData,
        });
        document.dispatchEvent(event);
        return {
          selected,
          text: clipboardData.getData("text/plain"),
          prevented: event.defaultPrevented,
        };
      });
      b.evidence.nativePointerCopy = pointerCopy;
      expect(pointerCopy.selected).toContain("READY:日本語");
      expect(pointerCopy).toHaveProperty("text", "READY:日本語").toHaveProperty("prevented", true);
      const copied = await b.page.locator(".terminal-screen .term-dom").evaluate((root) => {
        const range = document.createRange();
        range.selectNodeContents(root);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);
        const clipboardData = new DataTransfer();
        const event = new ClipboardEvent("copy", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        });
        document.dispatchEvent(event);
        return {
          text: clipboardData.getData("text/plain"),
          prevented: event.defaultPrevented,
          acceptance:
            "Synthetic ClipboardEvent on actual daemon output; OS clipboard was not read or granted",
        };
      });
      b.evidence.shell = {
        id: previous.id,
        pid,
        colors,
        copied,
        rows: await screenLines(b.page),
      };
      d.evidence.shellPid = pid;
      expect(copied.prevented).toBe(true);
      expect(copied.text).toContain(logical).toContain("READY:日本語");
      expect((await d.ownedProcesses()).some((process) => process.pid === pid)).toBe(true);
      expect(b.errors).toHaveLength(0);
      return { ...previous, pid };
    },
  )
  .step(
    "Navigate away and reconnect to the same kept shell process",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.locator('a[aria-label="Settings"]').click();
      await b.page.locator(".terminal-screen").waitFor({ state: "detached" });
      expect(await d.list()).toContain(`${previous.id}  running`);
      expect((await d.ownedProcesses()).some((process) => process.pid === previous.pid)).toBe(true);
      await b.page.locator(`.list-row.terminal[data-key="terminal:${previous.id}"]`).click();
      await b.page.locator(".terminal-screen .term-view[data-state='connected']").waitFor();
      expect(await lineStarting(b.page, "KEEP_PID=")).toBe(`KEEP_PID=${previous.pid}`);
      await b.page.locator(input).focus();
      await b.page.keyboard.type(String.raw`printf '\nREOPEN_PID=%s\n' "$$"`);
      await b.page.keyboard.press("Enter");
      expect(await lineStarting(b.page, "REOPEN_PID=")).toBe(`REOPEN_PID=${previous.pid}`);
      expect(b.errors).toHaveLength(0);
      b.evidence.reopenedSamePid = previous.pid;
      return previous;
    },
  )
  .step(
    "Read ten thousand UTF-8 lines and accept follow-up input through the live stream",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const marker = `${d.folder.split("/").at(-1)}_LONG_DONE`;
      const started = performance.now();
      await b.page.locator(input).focus();
      await b.page.keyboard.type(`cat long-output.txt; printf '\\n${marker}\\n'`);
      await b.page.keyboard.press("Enter");
      expect(await lineStarting(b.page, marker)).toBe(marker);
      expect(await lineStarting(b.page, "10000 日本語")).toBe(
        "10000 日本語 café UTF8 terminal flow",
      );
      await b.page.keyboard.type(String.raw`printf 'FOLLOW_PID=%s\n' "$$"`);
      await b.page.keyboard.press("Enter");
      expect(await lineStarting(b.page, "FOLLOW_PID=")).toBe(`FOLLOW_PID=${previous.pid}`);
      const result = {
        lines: 10000,
        marker,
        elapsedMilliseconds: performance.now() - started,
        rows: await screenLines(b.page),
        acceptance:
          "Actual cat output over daemon/Link/worker with a follow-up command; elapsed time recorded without a performance threshold",
      };
      b.evidence.longOutput = result;
      d.evidence.longOutput = result;
      await d.capture("daemon-long-output");
      expect(b.errors).toHaveLength(0);
      return previous;
    },
    { timeout: 20000 },
  )
  .step(
    "Stop the shell through the UI and remove it from the watched tree",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.getByRole("button", { name: "Stop terminal", exact: true }).click();
      await b.page
        .locator(".terminal-view-status")
        .filter({
          hasText: "Terminal stopped",
        })
        .waitFor();
      await b.page
        .locator(`.list-row.terminal[data-key="terminal:${previous.id}"]`)
        .waitFor({ state: "detached" });
      await d.until(async () => !(await d.list()).includes(previous.id));
      await d.until(async () => !(await d.processExists(previous.pid)));
      expect(b.errors).toHaveLength(0);
      d.evidence.uiStopped = previous;
      await b.page
        .waitForFunction(
          () => document.querySelector(".terminal-facts dd")?.textContent === "Ended",
          undefined,
          { timeout: 5000 },
        )
        .finally(async () => {
          b.evidence.detailsAfterStop = await b.page
            .locator(".terminal-facts dd")
            .first()
            .textContent();
        });
      expect(await b.page.locator(".terminal-facts dd").first().textContent()).toBe("Ended");
      return { ...previous, stopped: true };
    },
  )
  .step(
    "Clean disposable terminals, server and daemon without orphan processes",
    async ({ resources: { daemon: d }, previous }) => {
      expect(previous.stopped).toBe(true);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
