// The terminal draws its cursor only while its input has the focus, without a server.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const story = `${pathToFileURL(resolve("dist/storybook/iframe.html"))}?id=terminal--live-input&viewMode=story`;
  await page.goto(story);
  await page.waitForSelector('[data-live-ready="true"]');
  const input = page.locator(".term-input");
  const cursor = page.locator(".term-cursor");
  const drawn = async (expected: boolean, how: string) => {
    await page
      .waitForFunction(
        (want) => {
          const node = document.querySelector(".term-cursor");
          return node !== null && (getComputedStyle(node).display !== "none") === want;
        },
        expected,
        { timeout: 2000 },
      )
      .catch(() => {});
    assert.equal(
      await cursor.isVisible(),
      expected,
      `the cursor is ${expected ? "" : "not "}drawn ${how}`,
    );
  };
  await page.evaluate(() => {
    const other = document.createElement("button");
    other.className = "elsewhere";
    other.textContent = "elsewhere";
    document.body.prepend(other);
  });

  await input.focus();
  await drawn(true, "once typed in");
  await page.locator(".elsewhere").focus();
  await drawn(false, "while the focus is elsewhere");
  await input.focus();
  await drawn(true, "when the focus comes back");

  // A tab left is parked out of sight with its input focused, and the focus
  // goes elsewhere when it is shown again.
  for (const move of ["moveBefore", "insertBefore"] as const) {
    await input.focus();
    await page.evaluate(async (how) => {
      const view = document.querySelector(".term-view") as HTMLElement;
      const home = view.parentElement as HTMLElement;
      const parking = document.createElement("div");
      parking.hidden = true;
      home.after(parking);
      const frame = () => new Promise(requestAnimationFrame);
      parking[how](view, null);
      for (let drawn = 0; drawn < 5; drawn++) await frame();
      home[how](view, null);
      for (let drawn = 0; drawn < 5; drawn++) await frame();
      (document.querySelector(".elsewhere") as HTMLElement).focus();
    }, move);
    await drawn(false, `after its tab was left and shown again (${move})`);
    await input.focus();
    await drawn(true, `when typed in again after its tab was left (${move})`);
  }

  // An ended terminal stays on screen, and nothing is typed into it.
  await input.focus();
  await drawn(true, "before it ends");
  await page.evaluate(() => {
    const view = document.querySelector(".term-view") as HTMLElement;
    (document.querySelector(".live-detach") as HTMLButtonElement).click();
    document.body.append(view);
  });
  await drawn(false, "once it has ended");
  console.log("Terminal cursor checks passed");
} finally {
  await browser.close();
}
