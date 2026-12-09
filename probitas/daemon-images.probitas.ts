import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const surface = ".content-pane .term-view";
const fixture = fileURLToPath(new URL("./images-program.py", import.meta.url));
const picture = `${surface} .term-picture[data-image-id="99"]`;
async function events(file: string) {
  return (await readFile(file, "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { phase: string; pid: number });
}
async function renderedImage(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>(
      '.content-pane .term-picture[data-image-id="99"] img.term-image',
    );
    return image?.complete && image.naturalWidth === 2 && image.naturalHeight === 1;
  });
  return b.page.locator(picture).evaluate((root) => {
    const image = root.querySelector<HTMLImageElement>("img.term-image") as HTMLImageElement;
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d") as CanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    const screen = root.closest(".term-view")?.querySelector(".term-dom") as HTMLElement;
    const run = Array.from(screen.querySelectorAll<HTMLElement>(".term-run")).find((node) =>
      /^[\x20-\x7e]+$/.test(node.textContent ?? ""),
    ) as HTMLElement;
    const row = screen.querySelector("[data-row]") as HTMLElement;
    const bounds = root.getBoundingClientRect();
    const origin = screen.getBoundingClientRect();
    return {
      pixels: Array.from(context.getImageData(0, 0, 2, 1).data),
      natural: [image.naturalWidth, image.naturalHeight],
      layer: root.closest(".term-image-layer")?.getAttribute("data-layer"),
      pointer: [getComputedStyle(root).pointerEvents, getComputedStyle(image).pointerEvents],
      bounds: {
        x: bounds.x - origin.x,
        y: bounds.y - origin.y,
        width: bounds.width,
        height: bounds.height,
      },
      cell: Number.parseFloat(run.style.width) / (run.textContent?.length ?? 1),
      rowHeight: row.getBoundingClientRect().height,
    };
  });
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

export default scenario("daemon-native-kitty-images", {
  tags: ["terminal", "images", "browser", "daemon"],
  timeout: 120000,
})
  .resource("daemon", () => DaemonCase.open("daemon-images"), { timeout: 90000 })
  .step(
    "Send actual native RGBA image pixels and selectable Japanese terminal output",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      await b.page.locator(`${surface}[data-state="connected"]`).waitFor();
      const file = join(d.folder, "images-events.jsonl");
      await b.page.locator(`${surface} textarea`).focus();
      await b.page.keyboard.type(`python3 '${fixture}' '${file}'`);
      await b.page.keyboard.press("Enter");
      await d.until(async () => (await events(file)).some((event) => event.phase === "ready"));
      await b.page
        .locator(`${surface} [data-row]`)
        .filter({ hasText: /^IMAGES_READY/ })
        .waitFor();
      const pid = (await events(file))[0].pid;
      const rows = await b.page.locator(`${surface} [data-row]`).allTextContents();
      const count = await b.page.locator(picture).count();
      b.evidence.nativeReady = { pid, events: await events(file), rows, pictures: count };
      expect(pid).toBeGreaterThan(0);
      expect(rows.join("\n")).toContain("IMAGE_SELECT 日本語");
      await b.page.locator(picture).waitFor({ timeout: 5000 });
      expect(await b.page.locator(picture).count()).toBe(1);
      expect(b.errors).toHaveLength(0);
      return { file, pid };
    },
  )
  .step(
    "Decode the exact alpha pixels, scale the native placement and select text through its image",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const image = await renderedImage(d);
      b.evidence.initialImage = image;
      expect(image.pixels).toEqual([255, 0, 0, 255, 0, 255, 0, 128]);
      expect(image.natural).toEqual([2, 1]);
      expect(image.layer).toBe("above-text");
      expect(image.pointer).toEqual(["none", "none"]);
      expect(Math.abs(image.bounds.width - image.cell * 4)).toBeLessThanOrEqual(1);
      expect(Math.abs(image.bounds.height - image.rowHeight * 2)).toBeLessThanOrEqual(1);
      expect(Math.abs(image.bounds.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(image.bounds.y - image.rowHeight)).toBeLessThanOrEqual(1);
      const layers = await b.page
        .locator(`${surface} .term-image-layer`)
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-layer")).sort());
      expect(layers).toEqual(["above-text", "under-bg", "under-text"]);
      const row = b.page
        .locator(`${surface} [data-row]`)
        .filter({ hasText: /^IMAGE_SELECT 日本語/ });
      const bounds = await row.boundingBox();
      expect(bounds).not.toBeNull();
      const box = bounds as NonNullable<typeof bounds>;
      await b.page.mouse.move(box.x + 1, box.y + box.height / 2);
      await b.page.mouse.down();
      await b.page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 20 });
      await b.page.mouse.up();
      const copied = await b.page.evaluate(() => {
        const data = new DataTransfer();
        const event = new ClipboardEvent("copy", { cancelable: true, clipboardData: data });
        document.dispatchEvent(event);
        return {
          selected: document.getSelection()?.toString() ?? "",
          text: data.getData("text/plain"),
          prevented: event.defaultPrevented,
        };
      });
      b.evidence.imageSelection = copied;
      expect(copied.text).toBe("IMAGE_SELECT 日本語 graphics pointer baseline END_IMAGE");
      expect(copied.prevented).toBe(true);
      await d.capture("daemon-images-selection");
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Expose under-background pixels through default cells and clip every image layer to the native grid",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await key(d, previous.file, "u", "under-bg");
      await b.page
        .locator(
          `${surface} .term-image-layer[data-layer="under-bg"] .term-picture[data-image-id="99"]`,
        )
        .waitFor();
      const paint = async () =>
        b.page.locator(surface).evaluate((root) => {
          const screen = root.querySelector(".term-dom") as HTMLElement;
          const grid = screen.getBoundingClientRect();
          const image = root
            .querySelector('.term-picture[data-image-id="99"]')
            ?.getBoundingClientRect() as DOMRect;
          const x = image.x + 4,
            y = image.y + 4;
          return {
            covering: Array.from(root.querySelectorAll<HTMLElement>(".term-background-row > span"))
              .filter((node) => {
                const box = node.getBoundingClientRect();
                return box.x <= x && box.right > x && box.y <= y && box.bottom > y;
              })
              .map((node) => getComputedStyle(node).backgroundColor),
            layers: Array.from(root.querySelectorAll<HTMLElement>(".term-image-layer")).map(
              (node) => {
                const box = node.getBoundingClientRect();
                return {
                  layer: node.dataset.layer,
                  overflow: getComputedStyle(node).overflow,
                  delta: [
                    box.x - grid.x,
                    box.y - grid.y,
                    box.width - grid.width,
                    box.height - grid.height,
                  ],
                };
              },
            ),
          };
        });
      const defaults = await paint();
      b.evidence.defaultBackground = defaults;
      await d.capture("daemon-images-under-default-bg");
      expect(
        defaults.covering.every((color) => color === "transparent" || color === "rgba(0, 0, 0, 0)"),
      ).toBe(true);
      expect(defaults.layers.every((layer) => layer.overflow === "hidden")).toBe(true);
      expect(
        defaults.layers.every((layer) => layer.delta.every((delta) => Math.abs(delta) <= 0.5)),
      ).toBe(true);
      await key(d, previous.file, "g", "explicit-bg");
      await b.page.waitForFunction(() =>
        Array.from(
          document.querySelectorAll<HTMLElement>(".content-pane .term-background-row > span"),
        ).some((node) => getComputedStyle(node).backgroundColor === "rgb(25, 35, 48)"),
      );
      const explicit = await paint();
      b.evidence.explicitBackground = explicit;
      expect(explicit.covering).toContain("rgb(25, 35, 48)");
      await d.capture("daemon-images-under-explicit-bg");
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Reattach the same native image and program, replace its pixels and delete its placement",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page
        .locator(".content-pane")
        .getByRole("button", { name: "Close pane", exact: true })
        .click();
      expect(await d.processExists(previous.pid)).toBe(true);
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      const reopened = await renderedImage(d);
      expect(reopened.pixels).toEqual([255, 0, 0, 255, 0, 255, 0, 128]);
      await key(d, previous.file, "b", "barrier");
      expect(
        (await events(previous.file)).findLast((event) => event.phase === "barrier")?.pid,
      ).toBe(previous.pid);
      await key(d, previous.file, "r", "replaced");
      await b.page.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>(
          '.content-pane .term-picture[data-image-id="99"] img.term-image',
        );
        if (!image?.complete || image.naturalWidth !== 2) return false;
        const canvas = document.createElement("canvas");
        canvas.width = 2;
        canvas.height = 1;
        const context = canvas.getContext("2d");
        context?.drawImage(image, 0, 0);
        return context?.getImageData(0, 0, 1, 1).data[2] === 255;
      });
      const replacement = await renderedImage(d);
      b.evidence.lifecycle = { reopened, replacement, events: await events(previous.file) };
      expect(replacement.pixels).toEqual([0, 0, 255, 255, 255, 255, 0, 128]);
      await d.capture("daemon-images-replaced");
      await key(d, previous.file, "d", "deleted");
      await b.page.waitForFunction(
        () =>
          document.querySelectorAll('.content-pane .term-picture[data-image-id="99"]').length === 0,
      );
      expect(await b.page.locator(picture).count()).toBe(0);
      expect(b.errors).toHaveLength(0);
      return previous;
    },
  )
  .step(
    "Restore termios, stop the kept shell explicitly and remove every task-owned process",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await key(d, previous.file, "q", "done");
      await d.until(async () => !(await d.processExists(previous.pid)));
      await b.page.getByRole("button", { name: "Stop terminal", exact: true }).click();
      await d.until(async () => (await d.list()).trim() === "");
      expect(b.errors).toHaveLength(0);
      d.evidence.programEvents = await events(previous.file);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
