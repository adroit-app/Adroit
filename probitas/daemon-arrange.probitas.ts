import { expect, scenario } from "@probitas-test/probitas";
import type { Page } from "playwright";
import { DaemonCase } from "./daemon.ts";

const terminal = (id: string) => `.content-pane .terminal-screen[data-terminal-id="${id}"]`;
async function pid(page: Page, id: string, marker: string) {
  await page.locator(`${terminal(id)} .term-view[data-state="connected"]`).waitFor();
  await page.locator(`${terminal(id)} textarea`).focus();
  await page.keyboard.type(`printf '\\n${marker}=%s\\n' "$$"`);
  await page.keyboard.press("Enter");
  const row = page
    .locator(`${terminal(id)} [data-row]`)
    .filter({ hasText: new RegExp(`^${marker}=\\d+`) });
  await row.waitFor();
  return Number((await row.textContent())?.trim().slice(marker.length + 1));
}

export default scenario("daemon-arrange-only-keeps-programs", {
  tags: ["layout", "terminal", "browser", "daemon"],
  timeout: 120000,
})
  .resource("daemon", () => DaemonCase.open("daemon-arrange"), { timeout: 90000 })
  .step(
    "Keep only a focused terminal view while the other terminal program continues",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      const originalPid = await pid(b.page, d.seed, "ARRANGE_ORIGINAL");
      const second = (
        await d.terminal("start", ["--cwd", d.worktree, "--", "/bin/sh"])
      ).stdout.trim();
      await b.page.locator(`.list-row.terminal[data-key="terminal:${second}"]`).click();
      const secondPid = await pid(b.page, second, "ARRANGE_SECOND");
      expect(originalPid).toBeGreaterThan(0).not.toBe(secondPid);
      await b.page.getByRole("button", { name: "Merge previous tab", exact: true }).click();
      expect(await b.page.locator(".content-pane").count()).toBe(2);
      const upper = await b.page.locator(".content-pane.focused").getAttribute("data-pane-id");
      await b.page.getByRole("button", { name: "Split below", exact: true }).click();
      const lower = await b.page.locator(".content-pane.focused").getAttribute("data-pane-id");
      expect(lower).not.toBe(upper);
      await b.page.locator(".content-pane.focused textarea").focus();
      await b.page.keyboard.press("Control+q");
      await b.page.keyboard.press("k");
      expect(await b.page.locator(".content-pane.focused").getAttribute("data-pane-id")).toBe(
        upper,
      );
      await b.page.keyboard.press("Control+q");
      await b.page.keyboard.press("j");
      expect(await b.page.locator(".content-pane.focused").getAttribute("data-pane-id")).toBe(
        lower,
      );
      b.evidence.verticalFocus = { upper, lower };
      await b.page.getByLabel("Arrange panes", { exact: true }).selectOption("only");
      expect(await b.page.locator(".content-pane").count()).toBe(1);
      expect(await d.processExists(originalPid)).toBe(true);
      expect(await d.processExists(secondPid)).toBe(true);
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      expect(await pid(b.page, d.seed, "ARRANGE_REOPEN")).toBe(originalPid);
      b.evidence.programs = { originalPid, secondPid, second, listed: await d.list() };
      expect(b.errors).toHaveLength(0);
      return { originalPid, secondPid, second };
    },
  )
  .step(
    "Stop both actual programs explicitly and clean the disposable daemon",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page
        .locator(terminal(d.seed))
        .getByRole("button", { name: "Stop terminal", exact: true })
        .click();
      await d.until(async () => !(await d.processExists(previous.originalPid)));
      await b.page.locator(`.list-row.terminal[data-key="terminal:${previous.second}"]`).click();
      await b.page
        .locator(`${terminal(previous.second)} .term-view[data-state="connected"]`)
        .waitFor();
      await b.page
        .locator(terminal(previous.second))
        .getByRole("button", { name: "Stop terminal", exact: true })
        .click();
      await d.until(async () => !(await d.processExists(previous.secondPid)));
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
