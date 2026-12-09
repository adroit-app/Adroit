import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import type { Page } from "playwright";
import { DaemonCase } from "./daemon.ts";

interface ProgramEvent {
  type: "ready" | "mouse" | "barrier" | "done";
  pid?: number;
  code?: number;
  x?: number;
  y?: number;
  phase?: "press" | "release";
  mouse_count?: number;
}
const surface = ".content-pane .term-view";
const input = `${surface} textarea[aria-label="Terminal input"]`;
const baseline = "SELECT: 日本語 pointer selection baseline END_SELECT";
const fixture = fileURLToPath(new URL("./mouse-program.py", import.meta.url));
async function events(file: string): Promise<ProgramEvent[]> {
  const text = await readFile(file, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function barrier(d: DaemonCase, file: string): Promise<void> {
  const b = d.browser as NonNullable<typeof d.browser>;
  const count = (await events(file)).filter((event) => event.type === "barrier").length;
  await b.page.locator(input).focus();
  await b.page.keyboard.type("b");
  await d.until(
    async () => (await events(file)).filter((event) => event.type === "barrier").length > count,
    10000,
  );
}
async function geometry(page: Page) {
  return page.locator(`${surface} .term-dom`).evaluate((screen) => {
    const bounds = screen.getBoundingClientRect();
    const run = Array.from(screen.querySelectorAll<HTMLElement>(".term-run")).find((node) =>
      /^[\x20-\x7e]+$/.test(node.textContent ?? ""),
    ) as HTMLElement;
    const row = screen.querySelector<HTMLElement>("[data-row]") as HTMLElement;
    return {
      x: bounds.x,
      y: bounds.y,
      cell: Number.parseFloat(run.style.width) / (run.textContent?.length ?? 1),
      height: row.getBoundingClientRect().height,
    };
  });
}
async function pointerCopy(page: Page) {
  return page.evaluate(() => {
    const selected = document.getSelection()?.toString() ?? "";
    const data = new DataTransfer();
    const copy = new ClipboardEvent("copy", { cancelable: true, clipboardData: data });
    document.dispatchEvent(copy);
    return { selected, text: data.getData("text/plain"), prevented: copy.defaultPrevented };
  });
}
async function dragBaseline(
  page: Page,
  shift: boolean,
): Promise<Awaited<ReturnType<typeof pointerCopy>>> {
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  const row = page
    .locator(`${surface} .term-dom [data-row]`)
    .filter({ hasText: /^SELECT: 日本語/ })
    .first();
  const bounds = await row.boundingBox();
  expect(bounds).not.toBeNull();
  const box = bounds as NonNullable<typeof bounds>;
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 20 });
  await page.mouse.up();
  if (shift) await page.keyboard.up("Shift");
  return pointerCopy(page);
}

export default scenario("daemon-terminal-program-mouse", {
  tags: ["terminal", "mouse", "browser", "daemon"],
  timeout: 180000,
})
  .resource("daemon", () => DaemonCase.open("daemon-mouse"), { timeout: 90000 })
  .step(
    "Run a real raw-tty program that enables button-motion and SGR mouse reporting",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      await b.page.locator(`${surface}[data-state="connected"]`).waitFor();
      const file = join(d.folder, "mouse-events.jsonl");
      await b.page.locator(input).focus();
      await b.page.keyboard.type(`python3 '${fixture}' '${file}'`);
      await b.page.keyboard.press("Enter");
      await d.until(async () => (await events(file)).some((event) => event.type === "ready"));
      await b.page
        .locator(`${surface} [data-row]`)
        .filter({ hasText: /^MOUSE_READY/ })
        .waitFor();
      const point = await geometry(b.page);
      const pid = (await events(file)).find((event) => event.type === "ready")?.pid ?? 0;
      expect(pid).toBeGreaterThan(0);
      expect(b.errors).toHaveLength(0);
      d.evidence.program = { file, pid, initialEvents: await events(file) };
      b.evidence.programReady = {
        pid,
        events: await events(file),
        point,
        rows: await b.page.locator(`${surface} .term-dom [data-row]`).allTextContents(),
      };
      return { file, pid, point };
    },
  )
  .step(
    "Send one-based click coordinates and Control/Alt mouse modifiers to the actual program",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const { x, y, cell, height } = previous.point;
      await b.page.mouse.click(x + cell * 3.5, y + height * 1.5);
      await d.until(
        async () =>
          (await events(previous.file)).filter((event) => event.type === "mouse").length >= 2,
        10000,
      );
      const plain = (await events(previous.file)).filter((event) => event.type === "mouse");
      expect(plain)
        .toContainEqual({ type: "mouse", code: 0, x: 4, y: 2, phase: "press" })
        .toContainEqual({ type: "mouse", code: 0, x: 4, y: 2, phase: "release" });
      await b.page.keyboard.down("Control");
      await b.page.keyboard.down("Alt");
      await b.page.mouse.click(x + cell * 5.5, y + height * 1.5);
      await b.page.keyboard.up("Alt");
      await b.page.keyboard.up("Control");
      await d.until(
        async () =>
          (await events(previous.file)).some(
            (event) => event.code === 24 && event.x === 6 && event.y === 2,
          ),
        10000,
      );
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Report drag, release outside the view, and wheel through native SGR encoding",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const { x, y, cell, height } = previous.point;
      await b.page.mouse.move(x + cell * 3.5, y + height * 2.5);
      await b.page.mouse.down();
      await b.page.mouse.move(x + cell * 9.5, y + height * 2.5, { steps: 8 });
      await b.page.mouse.move(x - 30, y + height * 2.5, { steps: 8 });
      await b.page.mouse.up();
      await d.until(async () => {
        const mouse = (await events(previous.file)).filter((event) => event.type === "mouse");
        return (
          mouse.some((event) => event.code === 32) &&
          mouse.at(-1)?.phase === "release" &&
          mouse.at(-1)?.x === 1
        );
      }, 10000);
      await b.page.mouse.move(x + cell * 3.5, y + height * 2.5);
      await b.page.mouse.wheel(0, 120);
      await d.until(
        async () =>
          (await events(previous.file)).some(
            (event) => event.code === 65 && event.x === 4 && event.y === 3,
          ),
        10000,
      );
      const mouse = (await events(previous.file)).filter((event) => event.type === "mouse");
      b.evidence.programMouse = mouse;
      expect(mouse.some((event) => event.code === 32)).toBe(true);
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Report each transition in a two-button mouse chord",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const { x, y, cell, height } = previous.point;
      const before = (await events(previous.file)).filter((event) => event.type === "mouse").length;
      await b.page.evaluate(() => {
        const original = Worker.prototype.postMessage;
        const inputs: Array<{ type?: string; event?: { button?: string; action?: string } }> = [];
        const observation = {
          inputs,
          restore() {
            Worker.prototype.postMessage = original;
          },
        };
        (
          window as typeof window & { __mouseInputObservation: typeof observation }
        ).__mouseInputObservation = observation;
        Worker.prototype.postMessage = function (
          this: Worker,
          message: unknown,
          ...rest: unknown[]
        ) {
          const job = message as { op?: string; json?: string };
          if (job.op === "input" && typeof job.json === "string") inputs.push(JSON.parse(job.json));
          return Reflect.apply(original, this, [message, ...rest]);
        };
      });
      await b.page.mouse.move(x + cell * 4.5, y + height * 2.5);
      await b.page.mouse.down({ button: "left" });
      await b.page.mouse.down({ button: "right" });
      await b.page.mouse.up({ button: "left" });
      await b.page.mouse.up({ button: "right" });
      await barrier(d, previous.file);
      const received = (await events(previous.file))
        .filter((event) => event.type === "mouse")
        .slice(before);
      const inputJson = await b.page.evaluate(() => {
        const observation = (
          window as typeof window & {
            __mouseInputObservation: {
              inputs: Array<{ type?: string; event?: { button?: string; action?: string } }>;
              restore(): void;
            };
          }
        ).__mouseInputObservation;
        observation.restore();
        return observation.inputs.filter(
          (input) =>
            input.type === "mouse" &&
            (input.event?.button === "left" || input.event?.button === "right"),
        );
      });
      b.evidence.chord = { native: received, inputJson };
      expect(inputJson.map((input) => `${input.event?.action}:${input.event?.button}`)).toEqual([
        "press:left",
        "press:right",
        "release:left",
        "release:right",
      ]);
      // felis bf9a63ea, crates/felis-grid/src/mouse.rs button_code/encode_sgr,
      // clears normal release button bits: both native SGR releases carry code 0.
      expect(received.map(({ code, phase, x, y }) => ({ code, phase, x, y }))).toEqual([
        { code: 0, phase: "press", x: 5, y: 3 },
        { code: 2, phase: "press", x: 5, y: 3 },
        { code: 0, phase: "release", x: 5, y: 3 },
        { code: 0, phase: "release", x: 5, y: 3 },
      ]);
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Release program mouse state on lost pointer capture without duplicating mouseup",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const { x, y, cell, height } = previous.point;
      const before = (await events(previous.file)).filter((event) => event.type === "mouse").length;
      let capture: { id: number; held: boolean } | undefined;
      await b.page.locator(surface).evaluate((root) => {
        const lifecycle: Array<{ type: string; id: number }> = [];
        delete (root as HTMLElement).dataset.e2eGotPointerId;
        for (const type of [
          "pointerdown",
          "gotpointercapture",
          "lostpointercapture",
          "pointerup",
          "pointercancel",
        ])
          root.addEventListener(
            type,
            (event) => {
              const id = (event as PointerEvent).pointerId;
              lifecycle.push({ type, id });
              (root as HTMLElement).dataset.e2ePointerLifecycle = JSON.stringify(lifecycle);
              if (type === "pointerdown") (root as HTMLElement).dataset.e2ePointerId = String(id);
              if (type === "gotpointercapture")
                (root as HTMLElement).dataset.e2eGotPointerId = String(id);
            },
            { capture: true },
          );
        const original = Worker.prototype.postMessage;
        const inputs: unknown[] = [];
        const observation = {
          inputs,
          restore() {
            Worker.prototype.postMessage = original;
          },
        };
        (
          window as typeof window & { __lostCaptureObservation: typeof observation }
        ).__lostCaptureObservation = observation;
        Worker.prototype.postMessage = function (
          this: Worker,
          message: unknown,
          ...rest: unknown[]
        ) {
          const job = message as { op?: string; json?: string };
          if (job.op === "input" && typeof job.json === "string") {
            const input = JSON.parse(job.json);
            if (input.type === "mouse") inputs.push(input);
          }
          return Reflect.apply(original, this, [message, ...rest]);
        };
      });
      try {
        await b.page.mouse.move(x + cell * 7.5, y + height * 2.5);
        await b.page.mouse.down();
        await d.until(
          async () =>
            (await events(previous.file)).filter((event) => event.type === "mouse").length > before,
          10000,
        );
        // A pending capture can be cancelled without a lost event; activate it first.
        await b.page.mouse.move(x + cell * 7.5 + 1, y + height * 2.5);
        await b.page.waitForFunction(
          () => {
            const root = document.querySelector<HTMLElement>(".content-pane .term-view");
            return root?.dataset.e2eGotPointerId === root?.dataset.e2ePointerId;
          },
          undefined,
          { timeout: 3000 },
        );
        capture = await b.page.locator(surface).evaluate((root) => {
          const id = Number((root as HTMLElement).dataset.e2ePointerId);
          const held = root.hasPointerCapture(id);
          root.releasePointerCapture(id);
          return { id, held };
        });
        expect(capture.held).toBe(true);
        await b.page.mouse.move(x + cell * 7.5 + 2, y + height * 2.5);
        await b.page.waitForFunction(
          () => {
            const raw =
              document.querySelector<HTMLElement>(".content-pane .term-view")?.dataset
                .e2ePointerLifecycle ?? "[]";
            return JSON.parse(raw).some(
              (event: { type: string }) => event.type === "lostpointercapture",
            );
          },
          undefined,
          { timeout: 3000 },
        );
        await d.until(
          async () =>
            (await events(previous.file))
              .filter((event) => event.type === "mouse")
              .slice(before)
              .some((event) => event.phase === "release"),
          10000,
        );
        await b.page.mouse.up();
        await barrier(d, previous.file);
        const received = (await events(previous.file))
          .filter((event) => event.type === "mouse")
          .slice(before);
        expect(received.filter((event) => event.phase === "release")).toHaveLength(1);
        expect(b.errors).toHaveLength(0);
      } finally {
        const observation = await b.page.locator(surface).evaluate((root) => {
          const observation = (
            window as typeof window & {
              __lostCaptureObservation: { inputs: unknown[]; restore(): void };
            }
          ).__lostCaptureObservation;
          observation.restore();
          return {
            inputJson: observation.inputs,
            lifecycle: JSON.parse((root as HTMLElement).dataset.e2ePointerLifecycle ?? "[]"),
          };
        });
        b.evidence.lostCapture = {
          capture,
          ...observation,
          events: (await events(previous.file))
            .filter((event) => event.type === "mouse")
            .slice(before),
        };
      }
      return previous;
    },
  )
  .step(
    "Release a reported press when its pane closes while keeping the native program alive",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const { x, y, cell, height } = previous.point;
      const before = (await events(previous.file)).filter((event) => event.type === "mouse").length;
      await b.page.mouse.move(x + cell * 4.5, y + height * 2.5);
      await b.page.mouse.down();
      await d.until(
        async () =>
          (await events(previous.file)).filter((event) => event.type === "mouse").length > before,
        10000,
      );
      await b.page
        .locator('.content-pane.focused button[aria-label="Close pane"]')
        .evaluate((node) => (node as HTMLButtonElement).click());
      await d.until(
        async () =>
          (await events(previous.file))
            .filter((event) => event.type === "mouse")
            .slice(before)
            .some((event) => event.phase === "release"),
        10000,
      );
      expect(await d.processExists(previous.pid)).toBe(true);
      expect(await d.list()).toContain(d.seed);
      await b.page.mouse.up();
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      await b.page
        .locator(`${surface}[data-state="connected"][data-mouse-reporting="true"]`)
        .waitFor();
      await barrier(d, previous.file);
      const received = (await events(previous.file))
        .filter((event) => event.type === "mouse")
        .slice(before);
      b.evidence.closeWhilePressed = {
        events: received,
        programAlive: await d.processExists(previous.pid),
      };
      expect(received.map((event) => `${event.phase}:${event.code}`)).toEqual([
        "press:0",
        "release:0",
      ]);
      expect(await d.processExists(previous.pid)).toBe(true);
      expect(b.errors).toHaveLength(0);
      return { ...previous, point: await geometry(b.page) };
    },
  )
  .step(
    "Shift-drag selects and copies Japanese without delivering mouse input to the program",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const barrierBefore = (await events(previous.file)).filter(
        (event) => event.type === "barrier",
      ).length;
      await b.page.locator(input).focus();
      await b.page.keyboard.type("b");
      await d.until(
        async () =>
          (await events(previous.file)).filter((event) => event.type === "barrier").length >
          barrierBefore,
        10000,
      );
      const before = (await events(previous.file)).filter((event) => event.type === "mouse").length;
      await b.page
        .locator(`${surface} [data-row]`)
        .filter({ hasText: new RegExp(`^BARRIER ${before}\\s*$`) })
        .waitFor();
      const copy = await dragBaseline(b.page, true);
      b.evidence.shiftSelection = copy;
      b.evidence.shiftProgramEvents = await events(previous.file);
      expect(copy.selected).toContain("日本語");
      expect(copy.text).toContain(baseline);
      expect(copy.prevented).toBe(true);
      const barrierAfter = (await events(previous.file)).filter(
        (event) => event.type === "barrier",
      ).length;
      await b.page.locator(input).focus();
      await b.page.keyboard.type("b");
      await d.until(
        async () =>
          (await events(previous.file)).filter((event) => event.type === "barrier").length >
          barrierAfter,
        10000,
      );
      expect((await events(previous.file)).at(-1)?.mouse_count).toBe(before);
      expect(b.errors).toHaveLength(0);
      await d.capture("daemon-mouse-shift-selection");
      return previous;
    },
  )
  .step(
    "Exit the program and recover ordinary terminal selection after reporting is disabled",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.locator(input).focus();
      await b.page.keyboard.type("q");
      await d.until(async () => (await events(previous.file)).at(-1)?.type === "done", 10000);
      await b.page.locator(`${surface}[data-mouse-reporting="false"]`).waitFor({ timeout: 10000 });
      await b.page
        .locator(`${surface} [data-row]`)
        .filter({ hasText: /^MOUSE_DONE/ })
        .waitFor();
      const copy = await dragBaseline(b.page, false);
      b.evidence.ordinarySelection = copy;
      expect(copy.selected).toContain("日本語");
      expect(copy.text).toContain(baseline);
      expect(copy.prevented).toBe(true);
      await d.until(async () => !(await d.processExists(previous.pid)));
      expect(b.errors).toHaveLength(0);
      await d.capture("daemon-mouse-reporting-ended");
      return previous;
    },
  )
  .step(
    "Stop the kept shell and remove all test-owned processes",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      expect((await events(previous.file)).at(-1)?.type).toBe("done");
      await b.page.getByRole("button", { name: "Stop terminal", exact: true }).click();
      await d.until(async () => !(await d.list()).includes(d.seed));
      d.evidence.events = await events(previous.file);
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
