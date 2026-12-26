// Checks dragging the edges of the panels beside the content, in a real browser.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  await page.goto(`${base}?id=page--session-with-overview&viewMode=story&globals=theme:light`);
  await page.locator("adroit-chat").first().waitFor();
  const cdp = await page.context().newCDPSession(page);
  const styled: number[] = [];
  cdp.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value) {
      const args: unknown = event.args;
      if (event.name !== "UpdateLayoutTree" || typeof args !== "object" || args === null) continue;
      if ("elementCount" in args) styled.push(Number(args.elementCount));
    }
  });
  const width = (side: string) =>
    page.locator(`.${side}`).evaluate((panel) => Math.round(panel.getBoundingClientRect().width));
  const drawn = () =>
    page.evaluate(
      () =>
        new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))),
    );
  for (const [side, sign] of [
    ["sidebar", 1],
    ["details", -1],
  ] as const) {
    const from = await width(side);
    const box = await page.locator(`.${side}-splitter`).boundingBox();
    assert.ok(box);
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + sign * 10, y);
    await drawn();
    styled.length = 0;
    await cdp.send("Tracing.start", {
      transferMode: "ReportEvents",
      traceConfig: { includedCategories: ["devtools.timeline", "blink"] },
    });
    const moves = [20, 30, 40, 50, 60];
    for (const by of moves) {
      await page.mouse.move(x + sign * by, y);
      await drawn();
    }
    const ended = new Promise((done) => cdp.once("Tracing.tracingComplete", done));
    await cdp.send("Tracing.end");
    await ended;
    await page.mouse.up();
    assert.equal(await width(side), from + 60, `the ${side} follows its edge`);
    const [panel, all] = await page.evaluate(
      (side) => [
        document.querySelectorAll(`.${side} *`).length,
        document.querySelectorAll("*").length,
      ],
      side,
    );
    console.log(JSON.stringify({ side, panel, all, styled }));
    assert.ok(styled.length > 0, "the moves were traced");
    // The page may draw something of its own meanwhile; what a move costs, every move costs.
    assert.ok(
      styled.filter((count) => count >= 40).length < moves.length,
      `a move of the ${side}'s edge styles what it moves, not the whole page`,
    );
  }
} finally {
  await browser.close();
}
