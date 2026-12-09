import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const surface = ".content-pane .term-view";
const input = `${surface} textarea[aria-label="Terminal input"]`;
export default scenario("daemon-terminal-scrollback-button-keys", {
  tags: ["terminal", "scrollback", "keyboard", "browser", "daemon"],
  timeout: 120000,
})
  .resource("daemon", () => DaemonCase.open("daemon-scrollback-keys"), { timeout: 90000 })
  .step(
    "Keep Enter and Space on Back to live out of the shell's pending command",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      await b.page.locator(`${surface}[data-state="connected"]`).waitFor();
      await b.page.locator(input).focus();
      await b.page.keyboard.type(`tail -n 300 long-output.txt; printf '\\nBACK_PID=%s\\n' "$$"`);
      await b.page.keyboard.press("Enter");
      await b.page
        .locator(`${surface} [data-row]`)
        .filter({ hasText: /^BACK_PID=\d+/ })
        .waitFor();
      const pidRow =
        (await b.page.locator(`${surface} [data-row]`).allTextContents()).find((row) =>
          row.startsWith("BACK_PID="),
        ) ?? "";
      const pid = Number(pidRow.slice("BACK_PID=".length).trim());
      expect(pid).toBeGreaterThan(0);
      const cases: Array<{
        key: string;
        historyOffset: number;
        executed: boolean;
        pid: number;
        nativeSpaceEvents: number;
      }> = [];
      b.evidence.keyboardBack = cases;
      for (const key of ["Enter", "Space"]) {
        const marker = join(d.folder, `back-${key.toLowerCase()}-executed`);
        await b.page.locator(input).focus();
        await b.page.keyboard.type(`printf 'unexpected\\n' > '${marker}'`);
        const bounds = await b.page.locator(surface).boundingBox();
        expect(bounds).not.toBeNull();
        const box = bounds as NonNullable<typeof bounds>;
        await b.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await b.page.mouse.wheel(0, -120);
        await b.page.waitForFunction(
          () =>
            Number(
              document
                .querySelector(".content-pane .term-view")
                ?.getAttribute("data-viewport-offset"),
            ) > 0,
          undefined,
          { timeout: 10000 },
        );
        const historyOffset = Number(
          await b.page.locator(surface).getAttribute("data-viewport-offset"),
        );
        await b.page.evaluate(() => {
          const original = Worker.prototype.postMessage;
          const inputs: Array<{
            type?: string;
            event?: { key?: { key?: string; named?: { name?: string } } };
          }> = [];
          const observation = {
            inputs,
            restore() {
              Worker.prototype.postMessage = original;
            },
          };
          (
            window as typeof window & { __backKeyObservation: typeof observation }
          ).__backKeyObservation = observation;
          Worker.prototype.postMessage = function (
            this: Worker,
            message: unknown,
            ...rest: unknown[]
          ) {
            const job = message as { op?: string; json?: string };
            if (job.op === "input" && typeof job.json === "string")
              inputs.push(JSON.parse(job.json));
            return Reflect.apply(original, this, [message, ...rest]);
          };
        });
        await b.page.getByRole("button", { name: "Back to live terminal", exact: true }).focus();
        await b.page.keyboard.press(key);
        await b.page.waitForFunction(
          () =>
            document
              .querySelector(".content-pane .term-view")
              ?.getAttribute("data-viewport-offset") === "0",
          undefined,
          { timeout: 10000 },
        );
        // Clear the unsubmitted draft, then observe a later PTY output as a barrier.
        await b.page.locator(input).focus();
        await b.page.keyboard.press("Control+u");
        // No physical Space key is used by the barrier; IFS separates its words.
        await b.page.keyboard.type(`echo\${IFS}BACK_BARRIER_${key}`);
        await b.page.keyboard.press("Enter");
        await b.page
          .locator(`${surface} [data-row]`)
          .filter({ hasText: new RegExp(`^BACK_BARRIER_${key}\\s*$`) })
          .waitFor();
        const nativeSpaceEvents = await b.page.evaluate(() => {
          const observation = (
            window as typeof window & {
              __backKeyObservation: {
                inputs: Array<{
                  type?: string;
                  event?: { key?: { key?: string; named?: { name?: string } } };
                }>;
                restore(): void;
              };
            }
          ).__backKeyObservation;
          observation.restore();
          return observation.inputs.filter(
            (input) => input.type === "key" && input.event?.key?.named?.name === "space",
          ).length;
        });
        const executed = await readFile(marker).then(
          () => true,
          () => false,
        );
        cases.push({ key, historyOffset, executed, pid, nativeSpaceEvents });
        await d.capture(`daemon-scrollback-back-${key.toLowerCase()}`);
        expect(executed).toBe(false);
        expect(nativeSpaceEvents).toBe(0);
        expect(await d.processExists(pid)).toBe(true);
        expect(b.errors).toHaveLength(0);
      }
      return { pid };
    },
  )
  .step(
    "Stop the shell and clean every task-owned process",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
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
