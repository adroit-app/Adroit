import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, scenario } from "@probitas-test/probitas";
import type { Page } from "playwright";
import { DaemonCase } from "./daemon.ts";

const surface = ".content-pane .term-view";
const input = `${surface} textarea[aria-label="Terminal input"]`;
async function snapshot(page: Page, remember = false) {
  return page.locator(surface).evaluate((root, remember) => {
    const selection = document.getSelection();
    type Saved = {
      anchor: Node | null;
      focus: Node | null;
      anchorOffset: number;
      focusOffset: number;
    };
    const storage = window as typeof window & { __adroitRetainedSelection?: Saved };
    if (remember)
      storage.__adroitRetainedSelection = {
        anchor: selection?.anchorNode ?? null,
        focus: selection?.focusNode ?? null,
        anchorOffset: selection?.anchorOffset ?? 0,
        focusOffset: selection?.focusOffset ?? 0,
      };
    const saved = storage.__adroitRetainedSelection;
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", "UNCHANGED");
    const event = new ClipboardEvent("copy", { cancelable: true, clipboardData: clipboard });
    document.dispatchEvent(event);
    return {
      selected: selection?.toString() ?? "",
      copied: clipboard.getData("text/plain"),
      prevented: event.defaultPrevented,
      anchorSame: saved?.anchor === selection?.anchorNode,
      focusSame: saved?.focus === selection?.focusNode,
      anchorOffset: selection?.anchorOffset,
      focusOffset: selection?.focusOffset,
      originalAnchorConnected: saved?.anchor?.isConnected ?? false,
      originalFocusConnected: saved?.focus?.isConnected ?? false,
      offset: Number((root as HTMLElement).dataset.viewportOffset),
      visible: Array.from(root.querySelectorAll(".term-dom [data-row]")).map(
        (row) => row.textContent ?? "",
      ),
      retained: root.querySelectorAll("[data-retained-row]").length,
    };
  }, remember);
}

export default scenario("daemon-terminal-selection-retention", {
  tags: ["terminal", "selection", "scrollback", "browser", "daemon"],
  timeout: 120000,
})
  .resource("daemon", () => DaemonCase.open("daemon-selection-retention"), { timeout: 90000 })
  .step(
    "Select two actual Japanese terminal rows and preserve their native endpoints offscreen",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await writeFile(
        join(d.worktree, "retention.txt"),
        Array.from(
          { length: 600 },
          (_, index) => `RETAIN_${String(index + 1).padStart(4, "0")} 日本語 selection\n`,
        ).join(""),
      );
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      await b.page.locator(`${surface}[data-state="connected"]`).waitFor();
      await b.page.locator(input).focus();
      await b.page.keyboard.type(`cat retention.txt; printf '\\nRETAIN_PID=%s\\n' "$$"`);
      await b.page.keyboard.press("Enter");
      await b.page
        .locator(`${surface} [data-row]`)
        .filter({ hasText: /^RETAIN_PID=\d+/ })
        .waitFor();
      const rendered = await b.page.locator(`${surface} .term-dom [data-row]`).allTextContents();
      const pid = Number(
        (rendered.find((row) => row.startsWith("RETAIN_PID=")) ?? "")
          .slice("RETAIN_PID=".length)
          .trim(),
      );
      expect(pid).toBeGreaterThan(0);
      const rows = b.page
        .locator(`${surface} .term-dom [data-row]`)
        .filter({ hasText: /^RETAIN_\d{4} 日本語 selection/ });
      const first = rows.nth(1);
      const last = rows.nth(2);
      const expected = [
        (await first.textContent())?.trimEnd(),
        (await last.textContent())?.trimEnd(),
      ].join("\n");
      const start = await first.boundingBox();
      const end = await last.boundingBox();
      expect(start).not.toBeNull();
      expect(end).not.toBeNull();
      const a = start as NonNullable<typeof start>;
      const z = end as NonNullable<typeof end>;
      await b.page.mouse.move(a.x + 1, a.y + a.height / 2);
      await b.page.mouse.down();
      await b.page.mouse.move(z.x + z.width * 0.7, z.y + z.height / 2, { steps: 20 });
      await b.page.mouse.up();
      const before = await snapshot(b.page, true);
      b.evidence.before = before;
      expect(before.selected).toContain("日本語");
      expect(before.copied).toBe(expected);
      expect(before.prevented).toBe(true);
      const bounds = await b.page.locator(surface).boundingBox();
      expect(bounds).not.toBeNull();
      const box = bounds as NonNullable<typeof bounds>;
      await b.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await b.page.mouse.wheel(0, -1200);
      await b.page.waitForFunction(
        () =>
          Number(
            document.querySelector<HTMLElement>(".content-pane .term-view")?.dataset.viewportOffset,
          ) >= 60,
        undefined,
        { timeout: 10000 },
      );
      const after = await snapshot(b.page);
      b.evidence.after = after;
      await d.capture("daemon-selection-retention-offscreen");
      expect(after.visible.join("\n")).not.toContain(expected.split("\n")[0]);
      expect(after.selected).toBe(before.selected);
      expect(after.copied).toBe(before.copied);
      expect(after.prevented).toBe(true);
      expect(after.anchorSame).toBe(true);
      expect(after.focusSame).toBe(true);
      expect(after.anchorOffset).toBe(before.anchorOffset);
      expect(after.focusOffset).toBe(before.focusOffset);
      expect(after.retained).toBeGreaterThan(0).toBeLessThanOrEqual(rendered.length);
      expect(b.errors).toHaveLength(0);
      return { pid };
    },
  )
  .step(
    "Replace the pinned selection with a reverse Japanese selection and retain its direction",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page
        .getByRole("button", { name: "Back to live terminal", exact: true })
        .evaluate((button: HTMLElement) => button.click());
      await b.page.waitForFunction(
        () =>
          document.querySelector<HTMLElement>(".content-pane .term-view")?.dataset
            .viewportOffset === "0",
      );
      const rows = b.page.locator(`${surface} .term-dom [data-row]`).filter({
        hasText: /^RETAIN_\d{4} 日本語 selection/,
      });
      const first = await rows.nth(1).boundingBox();
      const last = await rows.nth(2).boundingBox();
      expect(first).not.toBeNull();
      expect(last).not.toBeNull();
      const a = first as NonNullable<typeof first>;
      const z = last as NonNullable<typeof last>;
      await b.page.mouse.move(z.x + z.width * 0.7, z.y + z.height / 2);
      await b.page.mouse.down();
      await b.page.mouse.move(a.x + 1, a.y + a.height / 2, { steps: 20 });
      await b.page.mouse.up();
      await b.page.waitForFunction(
        () => document.querySelectorAll(".content-pane [data-retained-row]").length === 0,
      );
      const before = await snapshot(b.page, true);
      b.evidence.reverseBefore = before;
      expect(before.copied).toContain("日本語");
      const reversed = await b.page.evaluate(() => {
        const selection = document.getSelection();
        return Boolean(
          selection?.anchorNode &&
            selection.focusNode &&
            selection.anchorNode.compareDocumentPosition(selection.focusNode) &
              Node.DOCUMENT_POSITION_PRECEDING,
        );
      });
      expect(reversed).toBe(true);
      await b.page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await b.page.mouse.wheel(0, -1200);
      await b.page.waitForFunction(
        () =>
          Number(
            document.querySelector<HTMLElement>(".content-pane .term-view")?.dataset.viewportOffset,
          ) >= 60,
      );
      const after = await snapshot(b.page);
      b.evidence.reverseAfter = after;
      await d.capture("daemon-selection-retention-reverse");
      expect(after.selected).toBe(before.selected);
      expect(after.copied).toBe(before.copied);
      expect(after.anchorSame).toBe(true);
      expect(after.focusSame).toBe(true);
      expect(after.anchorOffset).toBe(before.anchorOffset);
      expect(after.focusOffset).toBe(before.focusOffset);
      expect(after.retained).toBeGreaterThan(0).toBeLessThanOrEqual(before.visible.length);
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Clear retained selection, stop the shell and clean every task-owned process",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.evaluate(() => document.getSelection()?.removeAllRanges());
      await b.page.waitForFunction(
        () => document.querySelectorAll(".content-pane [data-retained-row]").length === 0,
        undefined,
        { timeout: 10000 },
      );
      await b.page.getByRole("button", { name: "Stop terminal", exact: true }).click();
      await d.until(async () => !(await d.processExists(previous.pid)));
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
