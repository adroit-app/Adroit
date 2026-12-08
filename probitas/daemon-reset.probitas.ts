import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const input = '.terminal-screen textarea[aria-label="Terminal input"]';
export default scenario("daemon-reset-keeps-stop-available", {
  tags: ["terminal", "browser", "daemon"],
  timeout: 240000,
})
  .resource("daemon", () => DaemonCase.open("daemon-input-reset"), {
    timeout: 180000,
  })
  .step(
    "Start a real UI shell and observe its process identity",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page
        .locator(`.list-row.group[data-terminal-cwd="${d.worktree}"]`)
        .first()
        .getByRole("button", { name: "Open shell here", exact: true })
        .click();
      await b.page.waitForURL(/#\/terminal\/[a-f0-9]{32}$/);
      const id = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
      await b.page.locator(".terminal-screen .term-view[data-state='connected']").waitFor();
      await b.page.locator(input).focus();
      await b.page.keyboard.type(String.raw`printf '\033[2J\033[HRESET_PID=%s\n' "$$"`);
      await b.page.keyboard.press("Enter");
      await b.page.waitForFunction(() =>
        Array.from(document.querySelectorAll(".terminal-screen .term-dom [data-row]")).some((row) =>
          row.textContent?.startsWith("RESET_PID="),
        ),
      );
      const line =
        (await b.page.locator(".terminal-screen .term-dom [data-row]").allTextContents()).find(
          (text) => text.startsWith("RESET_PID="),
        ) ?? "";
      const pid = Number(line.trim().slice("RESET_PID=".length));
      expect(pid).toBeGreaterThan(0);
      expect(await d.processExists(pid)).toBe(true);
      return { id, pid };
    },
  )
  .step(
    "Reset only the attachment with an oversized input frame and keep Stop enabled",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const bytes = (1 << 20) + 1;
      const prevented = await b.page.locator(input).evaluate((element, length) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "x".repeat(length));
        const event = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        });
        element.dispatchEvent(event);
        return event.defaultPrevented;
      }, bytes);
      expect(prevented).toBe(true);
      await b.page.locator(".terminal-view-status.failed").waitFor({
        timeout: 20000,
      });
      const reason = await b.page.locator(".terminal-view-status").textContent();
      const pidAlive = await d.processExists(previous.pid);
      const listing = await d.list();
      const stopEnabled = await b.page
        .getByRole("button", {
          name: "Stop terminal",
          exact: true,
        })
        .isEnabled();
      b.evidence.inputReset = {
        ...previous,
        bytes,
        reason,
        pidAlive,
        listing,
        stopEnabled,
        acceptance:
          "Synthetic plaintext ClipboardEvent over the real protocol; oversized frame rejected before enqueue; OS clipboard was not read or granted",
      };
      expect(reason).toMatch(/input|reset/i);
      expect(pidAlive).toBe(true);
      expect(listing).toContain(`${previous.id}  running`);
      expect(stopEnabled).toBe(true);
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Stop the still-running shell from the errored attachment screen",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.getByRole("button", { name: "Stop terminal", exact: true }).click();
      await b.page
        .locator(".terminal-view-status")
        .filter({
          hasText: "Terminal stopped",
        })
        .waitFor();
      await d.until(async () => !(await d.list()).includes(previous.id));
      await d.until(async () => !(await d.processExists(previous.pid)));
      expect(b.errors).toHaveLength(0);
      d.evidence.uiStoppedAfterReset = previous;
      await d[Symbol.asyncDispose]();
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
