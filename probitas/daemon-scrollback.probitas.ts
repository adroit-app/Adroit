import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, scenario } from "@probitas-test/probitas";
import type { Page } from "playwright";
import { DaemonCase } from "./daemon.ts";

const surface = ".content-pane .term-view";
const input = `${surface} textarea[aria-label="Terminal input"]`;
async function rows(page: Page, scope = surface): Promise<string[]> {
  return page.locator(`${scope} .term-dom [data-row]`).allTextContents();
}
async function offset(page: Page, scope = surface): Promise<number> {
  return Number(await page.locator(scope).getAttribute("data-viewport-offset"));
}
async function firstNumber(page: Page, scope = surface): Promise<number> {
  return Math.min(
    ...(await rows(page, scope)).flatMap((row) => {
      const match = /^SCROLL_(\d{4})/.exec(row);
      return match ? [Number(match[1])] : [];
    }),
  );
}
async function rowStarting(page: Page, prefix: string, scope = surface): Promise<string> {
  await page.waitForFunction(
    ({ selector, text }) =>
      Array.from(document.querySelectorAll(`${selector} .term-dom [data-row]`)).some((row) =>
        row.textContent?.startsWith(text),
      ),
    { selector: scope, text: prefix },
  );
  return (await rows(page, scope)).find((row) => row.startsWith(prefix))?.trimEnd() ?? "";
}
async function wheel(page: Page, delta: number, scope = surface): Promise<void> {
  const bounds = await page.locator(scope).boundingBox();
  expect(bounds).not.toBeNull();
  const box = bounds as NonNullable<typeof bounds>;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, delta);
}
async function waitOffset(page: Page, scope: string, minimum: number): Promise<void> {
  await page.waitForFunction(
    ({ selector, min }) =>
      Number(document.querySelector(selector)?.getAttribute("data-viewport-offset")) >= min,
    { selector: scope, min: minimum },
    { timeout: 10000 },
  );
}
async function live(page: Page, scope = surface): Promise<void> {
  await page
    .locator(scope)
    .getByRole("button", { name: "Back to live terminal", exact: true })
    .click();
  await page.waitForFunction(
    (selector) => document.querySelector(selector)?.getAttribute("data-viewport-offset") === "0",
    scope,
    { timeout: 10000 },
  );
}

export default scenario("daemon-terminal-scrollback", {
  tags: ["terminal", "scrollback", "browser", "daemon"],
  timeout: 180000,
})
  .resource("daemon", () => DaemonCase.open("daemon-scrollback"), { timeout: 90000 })
  .step(
    "Fill native terminal history with six hundred uniquely numbered UTF-8 lines",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await writeFile(
        join(d.worktree, "scrollback.txt"),
        Array.from(
          { length: 600 },
          (_, index) => `SCROLL_${String(index + 1).padStart(4, "0")} 日本語 history\n`,
        ).join(""),
      );
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      await b.page.locator(`${surface}[data-state="connected"]`).waitFor();
      await b.page.locator(input).focus();
      await b.page.keyboard.type(
        `cat scrollback.txt; printf '\\nSCROLL_LIVE_END\\nSCROLL_PID=%s\\n' "$$"`,
      );
      await b.page.keyboard.press("Enter");
      expect(await rowStarting(b.page, "SCROLL_LIVE_END")).toBe("SCROLL_LIVE_END");
      const pid = Number((await rowStarting(b.page, "SCROLL_PID=")).slice("SCROLL_PID=".length));
      const initialRows = await rows(b.page);
      const first = await firstNumber(b.page);
      expect(pid).toBeGreaterThan(0);
      expect(first).toBeGreaterThan(500).toBeLessThan(600);
      expect(initialRows.join("\n")).toContain("SCROLL_0600 日本語 history");
      b.evidence.initial = { rows: initialRows, first, pid, terminal: d.seed };
      d.evidence.shellPid = pid;
      expect(b.errors).toHaveLength(0);
      return { pid, first };
    },
  )
  .step(
    "Wheel into actual older rows and accumulate rapid native viewport steps",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      expect(await offset(b.page)).toBe(0);
      await wheel(b.page, -120);
      await waitOffset(b.page, surface, 1);
      const single = await offset(b.page);
      const older = await firstNumber(b.page);
      expect(older).toBeLessThan(previous.first);
      expect(
        Number(await b.page.locator(surface).getAttribute("data-viewport-max")),
      ).toBeGreaterThan(500);
      const bounds = await b.page.locator(surface).boundingBox();
      expect(bounds).not.toBeNull();
      const box = bounds as NonNullable<typeof bounds>;
      await b.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await Promise.all(Array.from({ length: 4 }, () => b.page.mouse.wheel(0, -120)));
      await waitOffset(b.page, surface, single * 5);
      const rapid = await offset(b.page);
      const oldest = await firstNumber(b.page);
      expect(rapid).toBeGreaterThanOrEqual(single * 5);
      expect(oldest).toBeLessThan(older);
      b.evidence.viewportSteps = { single, older, rapid, oldest, rows: await rows(b.page) };
      expect(b.errors).toHaveLength(0);
      return { ...previous, single, rapid, oldest };
    },
  )
  .step(
    "Select and copy a currently visible Japanese history row",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const row = b.page
        .locator(`${surface} .term-dom [data-row]`)
        .filter({ hasText: /^SCROLL_\d{4} 日本語 history/ })
        .nth(1);
      const expected = (await row.textContent())?.trimEnd() ?? "";
      const bounds = await row.boundingBox();
      expect(bounds).not.toBeNull();
      const box = bounds as NonNullable<typeof bounds>;
      await b.page.evaluate(() => document.getSelection()?.removeAllRanges());
      await b.page.mouse.move(box.x + 1, box.y + box.height / 2);
      await b.page.mouse.down();
      await b.page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 20 });
      await b.page.mouse.up();
      const copy = await b.page.evaluate(() => {
        const selection = document.getSelection()?.toString() ?? "";
        const data = new DataTransfer();
        const event = new ClipboardEvent("copy", { cancelable: true, clipboardData: data });
        document.dispatchEvent(event);
        return { selection, text: data.getData("text/plain"), prevented: event.defaultPrevented };
      });
      b.evidence.visibleHistorySelection = { expected, ...copy };
      expect(copy.selection).toContain("日本語");
      expect(copy.text).toBe(expected);
      expect(copy.prevented).toBe(true);
      expect(b.errors).toHaveLength(0);
      await d.capture("daemon-scrollback-visible-selection");
      return previous;
    },
  )
  .step(
    "Wheel toward newer rows and return explicitly to live output",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const before = await offset(b.page);
      await wheel(b.page, 120);
      await d.until(async () => (await offset(b.page)) < before, 10000);
      expect(await firstNumber(b.page)).toBeGreaterThan(previous.oldest);
      await live(b.page);
      expect(await rowStarting(b.page, "SCROLL_LIVE_END")).toBe("SCROLL_LIVE_END");
      expect(await offset(b.page)).toBe(0);
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Typing and pasting from history snap live and execute in the same shell process",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await wheel(b.page, -120);
      await waitOffset(b.page, surface, 1);
      await b.page.locator(input).focus();
      await b.page.keyboard.type(`printf 'TYPE_PID=%s\\n' "$$"`);
      await b.page.keyboard.press("Enter");
      expect(await rowStarting(b.page, "TYPE_PID=")).toBe(`TYPE_PID=${previous.pid}`);
      expect(await offset(b.page)).toBe(0);
      await wheel(b.page, -120);
      await waitOffset(b.page, surface, 1);
      await b.page.locator(input).focus();
      await b.page.locator(input).evaluate((node) => {
        const data = new DataTransfer();
        data.setData("text/plain", "printf 'PASTE_PID=%s\\n' \"$$\"\n");
        node.dispatchEvent(
          new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }),
        );
      });
      expect(await rowStarting(b.page, "PASTE_PID=")).toBe(`PASTE_PID=${previous.pid}`);
      expect(await offset(b.page)).toBe(0);
      expect(await d.processExists(previous.pid)).toBe(true);
      b.evidence.samePidAfterHistoryInput = { pid: previous.pid, rows: await rows(b.page) };
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Keep independent viewports in duplicate panes of the same terminal",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.getByRole("button", { name: "Split right", exact: true }).click();
      await b.page.waitForFunction(
        () =>
          document.querySelectorAll('.content-pane .term-view[data-state="connected"]').length ===
          2,
      );
      await b.page.waitForFunction(
        () => {
          const views = Array.from(document.querySelectorAll(".content-pane .term-view"));
          return (
            views.length === 2 &&
            views.every((view) =>
              Array.from(view.querySelectorAll(".term-dom [data-row]")).some((row) =>
                row.textContent?.startsWith("PASTE_PID="),
              ),
            )
          );
        },
        undefined,
        { timeout: 10000 },
      );
      const ids = await b.page
        .locator(".content-pane")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-pane-id")));
      expect(ids).toHaveLength(2);
      // A split changes the one native PTY size before its independent views browse.
      const expectedCols = await b.page
        .locator(surface)
        .last()
        .evaluate((view) => {
          const run = Array.from(view.querySelectorAll<HTMLElement>(".term-run")).find((node) =>
            /^[\x20-\x7e]+$/.test(node.textContent ?? ""),
          ) as HTMLElement;
          const cell = Number.parseFloat(run.style.width) / (run.textContent?.length ?? 1);
          return Math.max(1, Math.floor((view.clientWidth - 16) / cell));
        });
      const measured = () =>
        b.page.locator(surface).evaluateAll((views) =>
          views.map((view) => {
            const grid = view.querySelector<HTMLElement>(".term-dom") as HTMLElement;
            const run = Array.from(grid.querySelectorAll<HTMLElement>(".term-run")).find((node) =>
              /^[\x20-\x7e]+$/.test(node.textContent ?? ""),
            ) as HTMLElement;
            const cell = Number.parseFloat(run.style.width) / (run.textContent?.length ?? 1);
            const expectedWidth = Math.floor((view.clientWidth - 16) / cell) * cell;
            const gridWidth = Number.parseFloat(grid.style.width);
            return {
              pane: view.closest(".content-pane")?.getAttribute("data-pane-id"),
              clientWidth: view.clientWidth,
              gridWidth: grid.style.width,
              runText: run.textContent,
              runWidth: run.style.width,
              cell,
              expectedWidth,
              difference: gridWidth - expectedWidth,
            };
          }),
        );
      b.evidence.splitGeometry = { expectedCols, native: await d.list(), panes: await measured() };
      try {
        await d.until(
          async () =>
            Number(
              (await d.list())
                .split("\n")
                .find((line) => line.startsWith(`${d.seed}  `))
                ?.match(/running\s+(\d+)x/)?.[1],
            ) === expectedCols,
          10000,
        );
        await b.page.waitForFunction(
          () =>
            Array.from(document.querySelectorAll(".content-pane .term-view")).every((view) => {
              const grid = view.querySelector<HTMLElement>(".term-dom") as HTMLElement;
              const run = Array.from(grid.querySelectorAll<HTMLElement>(".term-run")).find((node) =>
                /^[\x20-\x7e]+$/.test(node.textContent ?? ""),
              ) as HTMLElement;
              const cell = Number.parseFloat(run.style.width) / (run.textContent?.length ?? 1);
              return (
                Math.abs(
                  Number.parseFloat(grid.style.width) -
                    Math.floor((view.clientWidth - 16) / cell) * cell,
                ) < 0.5
              );
            }),
          undefined,
          { timeout: 10000 },
        );
      } finally {
        b.evidence.splitGeometryAfter = {
          expectedCols,
          native: await d.list(),
          panes: await measured(),
        };
      }
      const first = `.content-pane[data-pane-id="${ids[0]}"] .term-view`;
      const second = `.content-pane[data-pane-id="${ids[1]}"] .term-view`;
      expect(await offset(b.page, first)).toBe(0);
      expect(await offset(b.page, second)).toBe(0);
      await wheel(b.page, -360, first);
      await waitOffset(b.page, first, 1);
      const firstHistory = await offset(b.page, first);
      expect(await offset(b.page, second)).toBe(0);
      await wheel(b.page, -120, second);
      await waitOffset(b.page, second, 1);
      const secondHistory = await offset(b.page, second);
      const firstAfterSecond = await offset(b.page, first);
      b.evidence.independentViewports = {
        firstHistory,
        secondHistory,
        firstAfterSecond,
        firstRows: await rows(b.page, first),
        secondRows: await rows(b.page, second),
      };
      expect(firstAfterSecond).toBe(firstHistory);
      expect(firstHistory).toBeGreaterThan(secondHistory);
      await live(b.page, first);
      expect(await offset(b.page, first)).toBe(0);
      expect(await offset(b.page, second)).toBe(secondHistory);
      expect(await d.processExists(previous.pid)).toBe(true);
      b.evidence.independentViewports = {
        firstHistory,
        secondHistory,
        firstRows: await rows(b.page, first),
        secondRows: await rows(b.page, second),
      };
      expect(b.errors).toHaveLength(0);
      await d.capture("daemon-scrollback-independent-viewports");
      return previous;
    },
  )
  .step(
    "Stop the kept shell explicitly and clean every disposable process",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page
        .locator(".content-pane .terminal-screen")
        .first()
        .getByRole("button", { name: "Stop terminal", exact: true })
        .click();
      await d.until(async () => !(await d.processExists(previous.pid)));
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
