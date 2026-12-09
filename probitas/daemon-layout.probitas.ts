import { expect, scenario } from "@probitas-test/probitas";
import type { Page } from "playwright";
import { DaemonCase } from "./daemon.ts";

const tabs = '.content-tabs [role="tab"]';
const panes = ".content-pane";
const terminal = (id: string) => `${panes} .terminal-screen[data-terminal-id="${id}"]`;
async function connected(page: Page, id: string, count = 1): Promise<void> {
  await page.waitForFunction(
    ({ selector, wanted }) =>
      document.querySelectorAll(`${selector} .term-view[data-state="connected"]`).length === wanted,
    { selector: terminal(id), wanted: count },
  );
}
async function pidOf(page: Page, id: string, marker: string): Promise<number> {
  await page
    .locator(`${terminal(id)} textarea[aria-label="Terminal input"]`)
    .first()
    .focus();
  await page.keyboard.type(`printf '\\033[2J\\033[H${marker}=%s\\n' "$$"`);
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    ({ selector, prefix }) =>
      Array.from(document.querySelectorAll(`${selector} [data-row]`)).some((row) =>
        row.textContent?.startsWith(prefix),
      ),
    { selector: terminal(id), prefix: `${marker}=` },
  );
  const rows = await page.locator(`${terminal(id)} [data-row]`).allTextContents();
  return Number(
    rows
      .find((row) => row.startsWith(`${marker}=`))
      ?.slice(marker.length + 1)
      .trim(),
  );
}
async function selectedTab(page: Page): Promise<string> {
  return (await page.locator(`${tabs}[aria-selected="true"]`).getAttribute("data-tab-id")) ?? "";
}
async function chooseTab(page: Page, tab: string): Promise<void> {
  await page.locator(`${tabs}[data-tab-id="${tab}"]`).click();
}

export default scenario("daemon-tabs-and-splits", {
  tags: ["layout", "terminal", "browser", "daemon"],
  timeout: 240000,
})
  .resource("daemon", () => DaemonCase.open("daemon-layout"), {
    timeout: 180000,
  })
  .step("Open two real shells in separate tabs", async ({ resources: { daemon: d } }) => {
    const b = d.browser as NonNullable<typeof d.browser>;
    await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
    await connected(b.page, d.seed);
    const firstTab = await selectedTab(b.page);
    const firstPid = await pidOf(b.page, d.seed, "FIRST_PID");
    expect(firstTab).not.toBe("");
    expect(firstPid).toBeGreaterThan(0);
    const before = await b.page.locator(tabs).count();
    const second = (
      await d.terminal("start", ["--cwd", d.worktree, "--", "/bin/sh"])
    ).stdout.trim();
    expect(second)
      .toMatch(/^[a-f0-9]{32}$/)
      .not.toBe(d.seed);
    await b.page.locator(`.list-row.terminal[data-key="terminal:${second}"]`).click();
    await connected(b.page, second);
    const secondTab = await selectedTab(b.page);
    const secondPid = await pidOf(b.page, second, "SECOND_PID");
    expect(secondTab).not.toBe(firstTab).not.toBe("");
    expect(secondPid).toBeGreaterThan(0).not.toBe(firstPid);
    expect(await b.page.locator(tabs).count()).toBe(before + 1);
    expect(b.errors).toHaveLength(0);
    const state = {
      first: d.seed,
      firstTab,
      firstPid,
      second,
      secondTab,
      secondPid,
      tabCount: before + 1,
    };
    d.evidence.shells = state;
    return state;
  })
  .step(
    "Select the first tab and split the kept terminal without starting another shell",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await chooseTab(b.page, previous.firstTab);
      await connected(b.page, previous.first);
      expect(await pidOf(b.page, previous.first, "RETURN_PID")).toBe(previous.firstPid);
      const firstPane = await b.page.locator(panes).first().getAttribute("data-pane-id");
      await b.page
        .locator(`${terminal(previous.first)} .term-view`)
        .evaluate((node) => node.setAttribute("data-e2e-instance", "original"));
      await b.page.getByRole("button", { name: "Split right", exact: true }).click();
      await connected(b.page, previous.first, 2);
      await b.page.waitForFunction((original) => {
        const pane = document.activeElement?.closest(".content-pane");
        return Boolean(pane && pane.getAttribute("data-pane-id") !== original);
      }, firstPane);
      expect(await b.page.locator(panes).count()).toBe(2);
      expect(await b.page.locator(tabs).count()).toBe(previous.tabCount);
      expect(await b.page.locator('[data-e2e-instance="original"]').count()).toBe(1);
      expect((await d.list()).match(/^[a-f0-9]{32}/gm)).toHaveLength(2);
      expect(await d.processExists(previous.firstPid)).toBe(true);
      expect(b.errors).toHaveLength(0);
      return { ...previous, firstPane };
    },
  )
  .step(
    "Resize a split without remounting its terminal attachments",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const workerUrls = b.page
        .workers()
        .map((worker) => worker.url())
        .sort();
      await b.page.locator(`${terminal(previous.first)} .term-view`).evaluateAll((nodes) =>
        nodes.forEach((node, index) => {
          node.setAttribute("data-e2e-resize", String(index));
        }),
      );
      const firstWidth = await b.page
        .locator(panes)
        .first()
        .evaluate((node) => node.getBoundingClientRect().width);
      const bar = b.page
        .locator('.content-split [role="separator"][aria-orientation="vertical"]')
        .first();
      const bounds = await bar.boundingBox();
      expect(bounds).not.toBeNull();
      const box = bounds as NonNullable<typeof bounds>;
      await b.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await b.page.mouse.down();
      await b.page.mouse.move(box.x + 70, box.y + box.height / 2, {
        steps: 12,
      });
      await b.page.mouse.up();
      const resizedWidth = await b.page
        .locator(panes)
        .first()
        .evaluate((node) => node.getBoundingClientRect().width);
      expect(resizedWidth).toBeGreaterThan(firstWidth + 40);
      expect(await b.page.locator("[data-e2e-resize]").count()).toBe(2);
      expect(
        b.page
          .workers()
          .map((worker) => worker.url())
          .sort(),
      ).toEqual(workerUrls);
      expect(await d.processExists(previous.firstPid)).toBe(true);
      expect(b.errors).toHaveLength(0);
      b.evidence.resize = { firstWidth, resizedWidth, workerUrls };
      return previous;
    },
  )
  .step(
    "Close a view while retaining the program and both tab identities",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page
        .locator(".content-pane.focused")
        .getByRole("button", { name: "Close pane", exact: true })
        .click();
      await connected(b.page, previous.first);
      expect(await b.page.locator(panes).count()).toBe(1);
      expect(await d.processExists(previous.firstPid)).toBe(true);
      expect(await d.list())
        .toContain(previous.first)
        .toContain(previous.second);
      await chooseTab(b.page, previous.secondTab);
      await connected(b.page, previous.second);
      expect(await pidOf(b.page, previous.second, "SECOND_RETURN_PID")).toBe(previous.secondPid);
      await chooseTab(b.page, previous.firstTab);
      await connected(b.page, previous.first);
      expect(await pidOf(b.page, previous.first, "FIRST_REOPEN_PID")).toBe(previous.firstPid);
      expect(await b.page.locator(tabs).count()).toBe(previous.tabCount);
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Reload and restore the active tab, split geometry and same shell programs",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.getByRole("button", { name: "Split below", exact: true }).click();
      await connected(b.page, previous.first, 2);
      const paneIds = await b.page
        .locator(panes)
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-pane-id")));
      await b.page.reload();
      await connected(b.page, previous.first, 2);
      expect(await selectedTab(b.page)).toBe(previous.firstTab);
      expect(await b.page.locator(tabs).count()).toBe(previous.tabCount);
      expect(
        await b.page
          .locator(panes)
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-pane-id"))),
      ).toEqual(paneIds);
      expect(await pidOf(b.page, previous.first, "AFTER_RELOAD_PID")).toBe(previous.firstPid);
      expect(await d.processExists(previous.secondPid)).toBe(true);
      expect(b.errors).toHaveLength(0);
      await d.capture("daemon-layout-restored");
      return previous;
    },
  )
  .step(
    "Deliver new shell output to both restored views of the same terminal",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const marker = `BOTH_LIVE_${crypto.randomUUID().replaceAll("-", "")}`;
      await b.page
        .locator(`${terminal(previous.first)} textarea[aria-label="Terminal input"]`)
        .first()
        .focus();
      await b.page.keyboard.type(`printf '\\n${marker}\\n'`);
      await b.page.keyboard.press("Enter");
      await b.page
        .waitForFunction(
          ({ selector, expected }) => {
            const views = Array.from(document.querySelectorAll(selector));
            return (
              views.length === 2 &&
              views.every((view) =>
                Array.from(view.querySelectorAll(".term-dom [data-row]")).some(
                  (row) => row.textContent?.trimEnd() === expected,
                ),
              )
            );
          },
          { selector: terminal(previous.first), expected: marker },
          { timeout: 10000 },
        )
        .finally(async () => {
          b.evidence.simultaneousOutput = {
            marker,
            panes: await b.page.locator(terminal(previous.first)).evaluateAll((views) =>
              views.map((view) => ({
                pane: view.closest(".content-pane")?.getAttribute("data-pane-id"),
                rows: Array.from(view.querySelectorAll(".term-dom [data-row]")).map(
                  (row) => row.textContent,
                ),
              })),
            ),
          };
          await d.capture("daemon-layout-simultaneous-output");
        });
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Resize a distinct background terminal when merging its tab without focusing it",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const nativeCols = async () =>
        Number(
          (await d.list())
            .split("\n")
            .find((line) => line.startsWith(`${previous.first}  `))
            ?.match(/running\s+(\d+)x/)?.[1],
        );
      const expectedCols = async () =>
        b.page
          .locator(`${terminal(previous.first)} .term-view`)
          .first()
          .evaluate((view) => {
            const screen = view.querySelector(".term-dom") as HTMLElement;
            const measure = document.createElement("span");
            const style = getComputedStyle(screen.querySelector(".term-run") ?? screen);
            measure.style.fontFamily = style.fontFamily;
            measure.style.fontSize = style.fontSize;
            measure.style.fontWeight = style.fontWeight;
            measure.style.fontStyle = style.fontStyle;
            measure.style.fontVariantLigatures = "none";
            measure.style.fontKerning = "none";
            measure.style.position = "absolute";
            measure.style.visibility = "hidden";
            measure.style.width = "max-content";
            measure.textContent = "M".repeat(100);
            view.append(measure);
            const cell = measure.getBoundingClientRect().width / 100;
            measure.remove();
            return {
              cols: Math.max(1, Math.floor((view.clientWidth - 16) / cell)),
              cell,
              pixels: view.clientWidth - 16,
              fontFamily: style.fontFamily,
              fontSize: style.fontSize,
              shorthand: style.font,
            };
          });
      const before = await nativeCols();
      await chooseTab(b.page, previous.secondTab);
      await connected(b.page, previous.second);
      await b.page.getByRole("button", { name: "Merge previous tab", exact: true }).click();
      await connected(b.page, previous.first, 2);
      await connected(b.page, previous.second);
      const focused = await b.page
        .locator(".content-pane.focused .terminal-screen")
        .getAttribute("data-terminal-id");
      expect(focused).toBe(previous.second);
      const measured = await expectedCols();
      const expected = measured.cols;
      b.evidence.backgroundGeometry = { before, expected, measured, focused };
      await d.until(async () => {
        const actual = await nativeCols();
        b.evidence.backgroundGeometry = { before, expected, actual, measured, focused };
        return actual === expected;
      }, 10000);
      const merged = await nativeCols();
      expect(merged).toBe(expected).toBeLessThan(before);
      const bar = b.page.locator(
        '.content-tree > .content-split > [role="separator"][aria-orientation="vertical"]',
      );
      const bounds = await bar.boundingBox();
      expect(bounds).not.toBeNull();
      const box = bounds as NonNullable<typeof bounds>;
      await b.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await b.page.mouse.down();
      await b.page.mouse.move(box.x + 50, box.y + box.height / 2, { steps: 12 });
      await b.page.mouse.up();
      const resizedMeasured = await expectedCols();
      const resizedExpected = resizedMeasured.cols;
      await d.until(async () => (await nativeCols()) === resizedExpected, 10000);
      const resized = await nativeCols();
      expect(resized).toBe(resizedExpected).toBeGreaterThan(merged);
      expect(
        await b.page
          .locator(".content-pane.focused .terminal-screen")
          .getAttribute("data-terminal-id"),
      ).toBe(previous.second);
      b.evidence.backgroundGeometry = {
        before,
        expected,
        merged,
        resizedExpected,
        resized,
        measured,
        resizedMeasured,
        focused,
      };
      expect(b.errors).toHaveLength(0);
      await d.capture("daemon-layout-background-resize");
      return previous;
    },
  )
  .step(
    "Explicitly stop both shells and clean all test-owned processes",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page
        .locator(terminal(previous.first))
        .first()
        .getByRole("button", { name: "Stop terminal", exact: true })
        .click();
      await d.until(async () => !(await d.processExists(previous.firstPid)));
      await connected(b.page, previous.second);
      await b.page
        .locator(terminal(previous.second))
        .getByRole("button", { name: "Stop terminal", exact: true })
        .click();
      await d.until(async () => !(await d.processExists(previous.secondPid)));
      expect(b.errors).toHaveLength(0);
      d.evidence.uiStopped = [previous.first, previous.second];
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
