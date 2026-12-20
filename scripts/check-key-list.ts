// Checks that the key list is no taller than what it lists, and that no row is cut where a column ends.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await browser.newPage();
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  for (const size of [
    { width: 1244, height: 1568 },
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await page.goto(`${base}?id=screens--key-list&viewMode=story&globals=theme:dark`);
    await page.locator("dialog[open] .keys-help-row").first().waitFor();
    const seen = await page.evaluate(() => {
      const box = (selector: string) => {
        const found = document.querySelector(selector);
        if (found === null) throw new Error(`no ${selector}`);
        return found.getBoundingClientRect();
      };
      const rows = [...document.querySelectorAll<HTMLElement>(".keys-help-row")];
      return {
        dialog: box("dialog[open]").toJSON() as DOMRect,
        blank: box(".view-body").bottom - box(".keys-help-columns").bottom,
        under: box(".view-buttons").top - box(".view-body").bottom,
        cut: rows.filter((row) => row.getClientRects().length !== 1).map((row) => row.title),
        wide: rows.filter((row) => row.scrollWidth > row.clientWidth).map((row) => row.title),
      };
    });
    const at = `at ${size.width}x${size.height}`;
    assert.ok(seen.dialog.top >= 0 && seen.dialog.bottom <= size.height, `within the window ${at}`);
    assert.ok(seen.blank <= 1 && seen.under <= 16, `no room left under the list ${at}`);
    assert.deepEqual(seen.cut, [], `rows cut between columns ${at}`);
    assert.deepEqual(seen.wide, [], `rows wider than their column ${at}`);
  }
  console.log("The key list fits what it lists and cuts no row");
} finally {
  await browser.close();
}
