// Checks the real panel inside a content pane, from static Storybook files.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage();
  await mkdir("dist/shots", { recursive: true });
  for (const height of [700, 1500]) {
    await page.setViewportSize({ width: 1100, height });
    const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
    await page.goto(`${base}?id=details-layout--mixed-in-pane&viewMode=story&globals=theme:light`);
    await page.waitForSelector(".content-pane-details .timeline-tree");
    const boxes = await page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element) throw new Error(`Missing ${selector}`);
        const rect = element.getBoundingClientRect();
        return {
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
          scroll: element.scrollHeight,
          client: element.clientHeight,
        };
      };
      return {
        own: box(".details-own"),
        foot: box(".details-panel-foot"),
        panel: box(".content-pane-details .details-panel"),
        timeline: box('[data-component="timeline"] .details-part-body'),
        tree: box(".timeline-panel"),
        images: box('[data-component="images"]'),
        usage: box(".content-pane-details .details-usage"),
      };
    });
    console.log(JSON.stringify({ height, ...boxes }));
    assert.ok(
      Math.abs(boxes.foot.bottom - boxes.own.bottom) <= 1 && boxes.foot.height < 350,
      "the footer must sit at the bottom without a large empty region",
    );
    assert.ok(
      boxes.panel.height > boxes.own.height * 0.65,
      "the tab must use the panel's available height",
    );
    assert.ok(
      boxes.timeline.bottom <= boxes.images.top + 1,
      "timeline and images must have separate layout boxes",
    );
    const image = page.locator(".details-list-thumb");
    assert.ok(
      await image.evaluate((image) => {
        const body = image.closest(".details-part-body");
        return body !== null && body.clientHeight >= image.getBoundingClientRect().height;
      }),
      "an image's section must keep enough height to show its thumbnail",
    );
    await image.scrollIntoViewIfNeeded();
    await image.click({ trial: true });
    assert.equal(
      await image.evaluate((image) => {
        const rect = image.getBoundingClientRect();
        return (
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === image
        );
      }),
      true,
      "timeline content must not cover the following image",
    );
    await page.waitForSelector('.details-panel-foot [data-component="usage"]');
    await page.waitForSelector('.details-panel-foot [data-component="machine"]');
    for (const name of ["processor", "graphics", "memory", "storage"]) {
      assert.equal(
        await page.locator(`.details-machine .meter.${name}`).isVisible(),
        true,
        `the configured Machine component must show its ${name} reading`,
      );
    }
    assert.equal(
      await page.locator(".details-foot").isVisible(),
      false,
      "there must be no duplicate machine footer",
    );
    await page.locator(".details").screenshot({ path: `dist/shots/details-fixed-${height}.png` });
    await page.goto(`${base}?id=details-layout--hidden-meters&viewMode=story`);
    await page.waitForSelector(".timeline-tree");
    assert.equal(
      await page.locator(".details-own .details-usage").count(),
      0,
      "removed usage must stay removed",
    );
    assert.equal(
      await page.locator('[data-component="machine"]').count(),
      0,
      "removed machine meters must stay removed",
    );
  }
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  await page.goto(`${base}?id=content--terminal-in-window&viewMode=story`);
  await page.waitForSelector(".details-foot .meter", { state: "attached" });
  assert.equal(
    await page.locator(".details-foot").isVisible(),
    true,
    "terminals keep their machine meters",
  );
  for (const name of ["processor", "graphics", "memory", "storage"]) {
    assert.equal(
      await page.locator(`.details-foot .meter.${name}`).isVisible(),
      true,
      `the machine footer must show its ${name} reading`,
    );
  }
  console.log("Details layout checks passed");
} finally {
  await browser.close();
}
