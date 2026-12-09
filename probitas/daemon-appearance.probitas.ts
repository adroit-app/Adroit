import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const surface = ".content-pane .term-view";
const fixture = fileURLToPath(new URL("./appearance-program.py", import.meta.url));
async function events(file: string) {
  return (await readFile(file, "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { phase: string; pid: number });
}
async function key(d: DaemonCase, file: string, pressed: string, phase: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  const before = (await events(file)).filter((event) => event.phase === phase).length;
  await b.page.locator(`${surface} textarea`).focus();
  await b.page.keyboard.type(pressed);
  await d.until(
    async () => (await events(file)).filter((event) => event.phase === phase).length > before,
  );
}
async function colors(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  return b.page.locator(surface).evaluate((root) => {
    const run = (prefix: string) =>
      Array.from(root.querySelectorAll<HTMLElement>(".term-run")).find((node) =>
        node.textContent?.startsWith(prefix),
      ) as HTMLElement;
    return {
      palette: getComputedStyle(run("PALETTE_RED")).color,
      foreground: getComputedStyle(run("DEFAULT_TEXT")).color,
      background: getComputedStyle(root.querySelector(".term-dom") as HTMLElement).backgroundColor,
    };
  });
}
async function cursor(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  return b.page.locator(`${surface} .term-cursor`).evaluate((node) => {
    const style = getComputedStyle(node),
      box = node.getBoundingClientRect();
    const glyph = node.querySelector<HTMLElement>(".term-cursor-glyph");
    return {
      shape: (node as HTMLElement).dataset.shape,
      color: style.backgroundColor,
      width: box.width,
      height: box.height,
      animation: style.animationName,
      blinking: node.classList.contains("term-cursor-blinking"),
      glyph: glyph
        ? {
            text: glyph.textContent,
            hidden: Boolean(glyph.closest('[aria-hidden="true"]')),
            select: getComputedStyle(glyph).userSelect,
          }
        : null,
    };
  });
}
async function opacity(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  return b.page.locator(`${surface} .term-cursor`).evaluate(async (node) => {
    const values: number[] = [];
    const start = performance.now();
    await new Promise<void>((resolve) => {
      const sample = () => {
        values.push(Number(getComputedStyle(node).opacity));
        if (performance.now() - start >= 1100) resolve();
        else requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    return { min: Math.min(...values), max: Math.max(...values), samples: values.length };
  });
}

export default scenario("daemon-native-terminal-appearance", {
  tags: ["terminal", "appearance", "browser", "daemon"],
  timeout: 120000,
})
  .resource("daemon", () => DaemonCase.open("daemon-appearance"), { timeout: 90000 })
  .step(
    "Update an existing indexed-red row from native OSC4 without repainting its text",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      await b.page.locator(`${surface}[data-state="connected"]`).waitFor();
      const file = join(d.folder, "appearance-events.jsonl");
      await b.page.locator(`${surface} textarea`).focus();
      await b.page.keyboard.type(`python3 '${fixture}' '${file}'`);
      await b.page.keyboard.press("Enter");
      await d.until(async () => (await events(file)).some((event) => event.phase === "ready"));
      await b.page
        .locator(`${surface} [data-row]`)
        .filter({ hasText: /^APPEARANCE_READY/ })
        .waitFor();
      const before = await colors(d);
      await key(d, file, "p", "palette");
      await d
        .until(async () => (await colors(d)).palette === "rgb(18, 52, 86)", 2000)
        .catch(() => {});
      const after = await colors(d);
      b.evidence.palette = { before, after, events: await events(file) };
      expect(after.palette).toBe("rgb(18, 52, 86)");
      expect(b.errors).toHaveLength(0);
      return { file, pid: (await events(file))[0].pid, before };
    },
  )
  .step(
    "Apply and reset native default foreground and background without repainting the rows",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await key(d, previous.file, "d", "defaults");
      await d.until(async () => {
        const actual = await colors(d);
        return actual.foreground === "rgb(35, 69, 103)" && actual.background === "rgb(52, 86, 120)";
      });
      const defaults = await colors(d);
      b.evidence.defaults = defaults;
      expect(defaults.foreground).toBe("rgb(35, 69, 103)");
      expect(defaults.background).toBe("rgb(52, 86, 120)");
      expect(defaults.palette).toBe("rgb(18, 52, 86)");
      await key(d, previous.file, "x", "reset");
      await d.until(async () => {
        const actual = await colors(d);
        return (
          actual.palette === previous.before.palette &&
          actual.foreground === previous.before.foreground &&
          actual.background === previous.before.background
        );
      });
      expect(await colors(d)).toEqual(previous.before);
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Project cursor color and shape while copying the original glyph exactly once",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const before = await cursor(d);
      await key(d, previous.file, "c", "cursor-color");
      await d.until(async () => (await cursor(d)).color === "rgb(171, 205, 239)");
      const block = await cursor(d);
      b.evidence.blockCursor = { before, block };
      expect(block.color).toBe("rgb(171, 205, 239)");
      expect(block.shape).toBe("block");
      expect(block.glyph).not.toBeNull();
      expect(block.glyph?.text).toBe("#");
      expect(block.glyph?.hidden).toBe(true);
      expect(block.glyph?.select).toBe("none");
      const row = b.page.locator(`${surface} .term-dom [data-row]`).filter({ hasText: /^#\s*$/ });
      const glyphGeometry = await row.evaluate((node) => {
        const original = node.querySelector<HTMLElement>(".term-run") as HTMLElement;
        const clone = document.querySelector<HTMLElement>(
          ".content-pane .term-cursor-glyph",
        ) as HTMLElement;
        const actual = (element: HTMLElement) => {
          const box = element.getBoundingClientRect();
          return {
            lineHeight: getComputedStyle(element).lineHeight,
            top: box.top,
            height: box.height,
          };
        };
        return { original: actual(original), clone: actual(clone) };
      });
      b.evidence.glyphGeometry = glyphGeometry;
      expect(glyphGeometry.clone.lineHeight).toBe(glyphGeometry.original.lineHeight);
      expect(glyphGeometry.clone.height).toBe(glyphGeometry.original.height);
      expect(Math.abs(glyphGeometry.clone.top - glyphGeometry.original.top)).toBeLessThanOrEqual(
        0.5,
      );
      const copied = await row.evaluate((node) => {
        const selection = document.getSelection();
        const range = document.createRange();
        range.selectNodeContents(node);
        selection?.removeAllRanges();
        selection?.addRange(range);
        const data = new DataTransfer();
        const event = new ClipboardEvent("copy", { cancelable: true, clipboardData: data });
        document.dispatchEvent(event);
        return {
          text: data.getData("text/plain"),
          prevented: event.defaultPrevented,
          real: node.textContent,
        };
      });
      b.evidence.cursorCopy = copied;
      expect(copied.text).toBe("#");
      expect(copied.prevented).toBe(true);
      await b.page.evaluate(() => document.getSelection()?.removeAllRanges());
      await d.capture("daemon-appearance-block-cursor");
      await key(d, previous.file, "k", "cursor-reset");
      await d.until(async () => (await cursor(d)).color === before.color);
      expect((await cursor(d)).color).toBe(before.color);
      await key(d, previous.file, "u", "underline");
      await d.until(async () => (await cursor(d)).shape === "underline");
      const underline = await cursor(d);
      expect(underline.width).toBe(block.width);
      expect(underline.height).toBeLessThan(block.height / 2);
      expect(underline.glyph).toBeNull();
      await key(d, previous.file, "r", "bar");
      await d.until(async () => (await cursor(d)).shape === "bar");
      const bar = await cursor(d);
      expect(bar.height).toBe(block.height);
      expect(bar.width).toBeLessThan(block.width / 2);
      expect(bar.glyph).toBeNull();
      b.evidence.cursorShapes = { block, underline, bar };
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Actually blink between visible and hidden phases and respect steady and reduced motion",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await key(d, previous.file, "b", "blink");
      await d.until(async () => (await cursor(d)).blinking);
      const blinking = await cursor(d),
        blink = await opacity(d);
      b.evidence.blink = { blinking, blink };
      expect(blinking.animation).toBe("term-cursor-blink");
      expect(blink.min).toBeLessThanOrEqual(0.1);
      expect(blink.max).toBeGreaterThanOrEqual(0.9);
      await key(d, previous.file, "s", "steady");
      await d.until(async () => !(await cursor(d)).blinking);
      const steady = await opacity(d);
      b.evidence.steady = steady;
      expect(steady.min).toBe(1);
      expect(steady.max).toBe(1);
      await b.page.emulateMedia({ reducedMotion: "reduce" });
      await key(d, previous.file, "b", "blink");
      await d.until(async () => (await cursor(d)).blinking);
      const reduced = await opacity(d);
      b.evidence.reducedMotion = { cursor: await cursor(d), reduced };
      expect((await cursor(d)).animation).toBe("none");
      expect(reduced.min).toBe(1);
      expect(reduced.max).toBe(1);
      await b.page.emulateMedia({ reducedMotion: "no-preference" });
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Restore program appearance and termios then stop and clean the disposable terminal",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await key(d, previous.file, "q", "done");
      await d.until(async () => !(await d.processExists(previous.pid)));
      await b.page.getByRole("button", { name: "Stop terminal", exact: true }).click();
      await d.until(async () => (await d.list()).trim() === "");
      d.evidence.programEvents = await events(previous.file);
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
