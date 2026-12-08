import { expect, scenario } from "@probitas-test/probitas";
import { BrowserCase, ready, rows, screen, syntheticCopy } from "./browser.ts";

const logicalLine =
  "This is one long logical line. It wraps here with Japanese 日本語 and continues without inserting a newline when copied.";
const test = (name: string, narrow = false) =>
  scenario(name, { tags: ["terminal", "browser"] }).resource("browser", () =>
    BrowserCase.open(name, narrow),
  );

export default [
  test("native-trace")
    .step(
      "Render the same Japanese and combining native trace through the WASM worker",
      async ({ resources: { browser: b } }) => {
        const dom = await rows(b.page, "dom");
        const svg = await rows(b.page, "svg");
        expect(dom).toHaveLength(18).toEqual(svg);
        expect(b.page.workers().length).toBeGreaterThan(0);
        b.evidence.workerCount = b.page.workers().length;
        expect(dom.join("\n")).toContain("日本語の幅").toContain("café").toContain("🐈");
        expect(await b.page.locator(".term-comparison-status").textContent()).toContain(
          "one shared WASM shadow",
        );
        expect(b.errors).toHaveLength(0);
        b.evidence.rows = dom;
      },
    )
    .build(),
  test("cell-geometry")
    .step("Align row and wide-character cell geometry", async ({ resources: { browser: b } }) => {
      const geometry = await b.page.evaluate(() => {
        const dom = document.querySelector('[data-renderer="dom"] .term-screen') as HTMLElement;
        const svg = document.querySelector('[data-renderer="svg"] .term-screen') as SVGSVGElement;
        const wide = Array.from(dom.querySelectorAll("span")).find(
          (node) => node.textContent === "日",
        );
        const svgWide = Array.from(svg.querySelectorAll("text")).find(
          (node) => node.textContent === "日",
        );
        const svgAscii = Array.from(svg.querySelectorAll("text")).find((node) =>
          node.textContent?.startsWith("Hard line one."),
        );
        return {
          svgAsciiAdvance: svgAscii?.getSubStringLength(0, 1) ?? 0,
          svgWideWidth: Number(svgWide?.getAttribute("textLength")),
          wideOriginDifference: Math.abs(
            (wide?.offsetLeft ?? Infinity) - Number(svgWide?.getAttribute("x")),
          ),
          widthDifference: Math.abs(
            dom.getBoundingClientRect().width - svg.getBoundingClientRect().width,
          ),
          heightDifference: Math.abs(
            dom.getBoundingClientRect().height - svg.getBoundingClientRect().height,
          ),
          wideWidth: wide?.getBoundingClientRect().width ?? 0,
          cellWidth: dom.getBoundingClientRect().width / 60,
        };
      });
      b.evidence.geometry = geometry;
      expect(geometry.widthDifference).toBeLessThan(1);
      expect(geometry.heightDifference).toBeLessThan(1);
      expect(geometry.wideWidth / geometry.cellWidth).toBeCloseTo(2, 1);
      expect(geometry.svgWideWidth / geometry.cellWidth).toBeCloseTo(2, 1);
      expect(geometry.svgAsciiAdvance / geometry.cellWidth).toBeCloseTo(1, 1);
      expect(geometry.wideOriginDifference).toBeLessThan(1);
      expect(b.errors).toHaveLength(0);
    })
    .build(),
  test("soft-wrap-copy")
    .step(
      "Repair native DOM selection without introducing wrap filler or trailing padding",
      async ({ resources: { browser: b } }) => {
        await b.page
          .locator('[data-renderer="dom"]')
          .getByRole("button", {
            name: "Select sample",
            exact: true,
          })
          .click();
        const copied = await syntheticCopy(b.page, "dom");
        b.evidence.copy = copied;
        expect(copied.prevented).toBe(true);
        expect(copied.text).toContain(logicalLine).toContain("Hard line one.\nHard line two.");
        expect(copied.text.split("\n").every((line) => line === line.trimEnd())).toBe(true);
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  test("partial-wrap-copy")
    .step(
      "Retain a real trailing space when copying only the first wrapped row",
      async ({ resources: { browser: b } }) => {
        const firstRow = "This is one long logical line. It wraps here with Japanese ";
        const copied = await syntheticCopy(b.page, "dom", firstRow, true);
        b.evidence.copy = copied;
        expect(copied).toHaveProperty("prevented", true).toHaveProperty("text", firstRow);
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  test("unicode-copy")
    .step(
      "Preserve UTF-16 wide glyphs and combining marks in synthetic copy repair",
      async ({ resources: { browser: b } }) => {
        const wide = await syntheticCopy(b.page, "dom", "🐈  日本語");
        const marks = await syntheticCopy(b.page, "dom", "café");
        b.evidence.copy = { wide, marks };
        expect(wide).toHaveProperty("text", "🐈  日本語").toHaveProperty("prevented", true);
        expect(marks).toHaveProperty("text", "café").toHaveProperty("prevented", true);
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  test("native-pointer-selection")
    .step(
      "Compare native DOM and SVG pointer selection honestly",
      async ({ resources: { browser: b } }) => {
        for (const kind of ["dom", "svg"] as const) {
          await b.page.evaluate(() => document.getSelection()?.removeAllRanges());
          const box = await b.page.locator(`${screen(kind)} [data-row="2"]`).boundingBox();
          expect(box).toBeDefined().not.toBeNull();
          const area = box as NonNullable<typeof box>;
          await b.page.mouse.move(area.x + 1, area.y + area.height / 2);
          await b.page.mouse.down();
          await b.page.mouse.move(area.x + area.width * 0.5, area.y + area.height / 2, {
            steps: 20,
          });
          await b.page.mouse.up();
          const selected = await b.page.evaluate(() => document.getSelection()?.toString() ?? "");
          const copied = await b.page.evaluate(() => {
            const data = new DataTransfer();
            const event = new ClipboardEvent("copy", {
              cancelable: true,
              clipboardData: data,
            });
            document.dispatchEvent(event);
            return {
              text: data.getData("text/plain"),
              prevented: event.defaultPrevented,
            };
          });
          b.evidence[kind] = {
            selected,
            copied,
            nativePointerSelection: selected.length > 0,
            copyAcceptance: "Synthetic ClipboardEvent on a native pointer selection",
            osClipboardTested: false,
          };
          if (kind === "dom") {
            expect(selected).toContain("日本語の幅");
            expect(copied).toHaveProperty("prevented", true);
            expect(copied.text).toContain("日本語の幅");
          }
        }
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  test("replay-reset")
    .step("Measure 1,024 updates without page errors", async ({ resources: { browser: b } }) => {
      const initial = await rows(b.page, "dom");
      await b.page
        .getByRole("button", {
          name: "Replay 1,024 updates",
          exact: true,
        })
        .click();
      await b.page.waitForFunction(
        () =>
          document
            .querySelector(".term-comparison-status")
            ?.textContent?.startsWith("Replay complete."),
        undefined,
        { timeout: 90000 },
      );
      const metrics = await b.page.locator(".term-comparison-stats").evaluate((node) => ({
        dom: Number((node as HTMLElement).dataset.dom),
        svg: Number((node as HTMLElement).dataset.svg),
        shadow: Number((node as HTMLElement).dataset.shadow),
      }));
      b.evidence.cpuMillisecondsExcludingPaint = metrics;
      for (const value of Object.values(metrics)) {
        expect(value).toBeGreaterThan(0).toBeLessThan(Infinity);
      }
      expect(await rows(b.page, "dom")).toEqual(await rows(b.page, "svg"));
      expect(b.errors).toHaveLength(0);
      return initial;
    })
    .step(
      "Restore the captured initial native trace",
      async ({ resources: { browser: b }, previous }) => {
        await b.page.getByRole("button", { name: "Reset sample", exact: true }).click();
        await b.page.locator(ready).waitFor();
        await b.page.waitForFunction(() =>
          document.querySelector(".term-comparison-status")?.textContent?.startsWith("Ready."),
        );
        expect(await rows(b.page, "dom")).toEqual(previous);
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  test("font-size")
    .step(
      "Resize both renderers with the native font slider",
      async ({ resources: { browser: b } }) => {
        const before = await b.page.locator(screen("dom")).boundingBox();
        await b.page.getByRole("slider", { name: "Terminal font size" }).focus();
        await b.page.keyboard.press("End");
        await b.page.waitForFunction(
          () => document.querySelector("output")?.textContent === "20 px",
        );
        const after = await b.page.locator(screen("dom")).boundingBox();
        const svg = await b.page.locator(screen("svg")).boundingBox();
        expect(after?.width ?? 0).toBeGreaterThan(before?.width ?? Infinity);
        expect(Math.abs((after?.width ?? 0) - (svg?.width ?? Infinity))).toBeLessThan(1);
        expect(
          await b.page
            .locator(`${screen("dom")} span`)
            .first()
            .evaluate((node) => getComputedStyle(node).fontSize),
        ).toBe("20px");
        b.evidence.fontWidths = {
          before: before?.width,
          after: after?.width,
          svg: svg?.width,
        };
        expect(await rows(b.page, "dom")).toEqual(await rows(b.page, "svg"));
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  test("narrow-viewport", true)
    .step(
      "Stack panes while containing horizontal terminal scrolling",
      async ({ resources: { browser: b } }) => {
        const dom = await b.page.locator('[data-renderer="dom"]').boundingBox();
        const svg = await b.page.locator('[data-renderer="svg"]').boundingBox();
        expect(svg?.y ?? 0).toBeGreaterThan((dom?.y ?? 0) + (dom?.height ?? 0) - 1);
        expect(
          await b.page.evaluate(() => document.documentElement.scrollWidth),
        ).toBeLessThanOrEqual(390);
        expect(await rows(b.page, "dom"))
          .toEqual(await rows(b.page, "svg"))
          .toHaveLength(18);
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  test("reconnect-replay")
    .step(
      "Replay again after detaching during an active replay",
      async ({ resources: { browser: b } }) => {
        await b.page
          .getByRole("button", {
            name: "Replay 1,024 updates",
            exact: true,
          })
          .click();
        await b.page.waitForFunction(() =>
          document.querySelector(".term-comparison-status")?.textContent?.startsWith("Replaying…"),
        );
        await b.page.locator("adroit-terminal-comparison").evaluate((node) => {
          const parent = node.parentElement;
          node.remove();
          parent?.append(node);
        });
        await b.page.waitForFunction(() =>
          document.querySelector(".term-comparison-status")?.textContent?.startsWith("Ready."),
        );
        await b.page
          .getByRole("button", {
            name: "Replay 1,024 updates",
            exact: true,
          })
          .click();
        await b.page.waitForFunction(
          () =>
            document
              .querySelector(".term-comparison-status")
              ?.textContent?.startsWith("Replay complete."),
          undefined,
          { timeout: 90000 },
        );
        expect(b.errors).toHaveLength(0);
        b.evidence.reconnectedReplayCompleted = true;
      },
    )
    .build(),
];
