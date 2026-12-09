import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const surface = ".content-pane .term-view";
export default scenario("daemon-terminal-selected-softwrap-boundary", {
  tags: ["terminal", "selection", "scrollback", "browser", "daemon"],
  timeout: 120000,
})
  .resource("daemon", () => DaemonCase.open("daemon-selection-boundary"), { timeout: 90000 })
  .step(
    "Preserve meaningful spaces at a selected soft-wrap boundary after its successor leaves the viewport",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      await b.page.locator(`${surface}[data-state="connected"]`).waitFor();
      await b.page.locator(`${surface} textarea`).focus();
      await b.page.keyboard.type("tail -n 600 long-output.txt; printf '\\nBOUNDARY_READY\\n'");
      await b.page.keyboard.press("Enter");
      await b.page
        .locator(`${surface} [data-row]`)
        .filter({ hasText: /^BOUNDARY_READY/ })
        .waitFor();
      const native =
        (await d.list()).split("\n").find((line) => line.startsWith(`${d.seed}  `)) ?? "";
      const cols = Number(native.match(/running\s+(\d+)x/)?.[1]);
      expect(cols).toBeGreaterThan(20);
      const first = `EDGE_${"x".repeat(cols - 8)}   `;
      await writeFile(join(d.worktree, "edge.txt"), `${first}WRAPPED_SUCCESSOR_日本語_END\n`);
      await b.page.keyboard.type("cat edge.txt; printf '\\nBOUNDARY_END\\n'");
      await b.page.keyboard.press("Enter");
      await b.page
        .locator(`${surface} [data-row]`)
        .filter({ hasText: /^BOUNDARY_END/ })
        .waitFor();
      const row = b.page.locator(`${surface} .term-dom [data-row]`).filter({ hasText: /^EDGE_x+/ });
      const text = await row.textContent();
      expect(text).toBe(first);
      const bounds = await row.boundingBox();
      expect(bounds).not.toBeNull();
      const box = bounds as NonNullable<typeof bounds>;
      await b.page.mouse.move(box.x + 1, box.y + box.height / 2);
      await b.page.mouse.down();
      await b.page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 16 });
      await b.page.mouse.up();
      // Pin the exact outer-row boundary after a real drag: exclude its successor.
      await row.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);
      });
      const copy = async () =>
        b.page.evaluate(() => {
          const data = new DataTransfer();
          data.setData("text/plain", "UNCHANGED");
          const event = new ClipboardEvent("copy", { cancelable: true, clipboardData: data });
          document.dispatchEvent(event);
          return {
            text: data.getData("text/plain"),
            prevented: event.defaultPrevented,
            selected: document.getSelection()?.toString() ?? "",
          };
        });
      const before = await copy();
      expect(before.text).toBe(first);
      const view = await b.page.locator(surface).boundingBox();
      expect(view).not.toBeNull();
      const area = view as NonNullable<typeof view>;
      await b.page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
      await b.page.mouse.wheel(0, -1200);
      await b.page.waitForFunction(
        () =>
          Number(
            document.querySelector<HTMLElement>(".content-pane .term-view")?.dataset.viewportOffset,
          ) >= 60,
        undefined,
        { timeout: 10000 },
      );
      const after = await copy();
      b.evidence.boundary = { cols, first, before, after };
      await d.capture("daemon-selection-softwrap-boundary");
      expect(after.text).toBe(before.text);
      expect(after.prevented).toBe(true);
      expect(b.errors).toHaveLength(0);
      return { cols };
    },
  )
  .step(
    "Clear the selection and clean the disposable shell",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      expect(previous.cols).toBeGreaterThan(20);
      await b.page.evaluate(() => document.getSelection()?.removeAllRanges());
      await b.page.getByRole("button", { name: "Stop terminal", exact: true }).click();
      await d.until(async () => (await d.list()).trim() === "");
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
