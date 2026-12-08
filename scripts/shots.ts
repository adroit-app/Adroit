// Screenshots every story of the static Storybook build in both themes,
// opened from disk: Playwright drives Chromium over a pipe, so no port opens.
// Usage: bun scripts/shots.ts [story-id-substring...]
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const build = resolve("dist/storybook");
const out = resolve("dist/shots");
mkdirSync(out, { recursive: true });
const filters = process.argv.slice(2);
const index = JSON.parse(readFileSync(`${build}/index.json`, "utf8")) as {
  entries: Record<string, { id: string; type: string }>;
};
const ids = Object.values(index.entries)
  .filter((entry) => entry.type === "story")
  .map((entry) => entry.id)
  .filter((id) => filters.length === 0 || filters.some((filter) => id.includes(filter)));

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
const wide = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const narrow = await browser.newPage({ viewport: { width: 390, height: 844 } });
for (const page of [wide, narrow]) {
  page.on("pageerror", (error) => console.error(`page error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") console.error(`console: ${message.text()}`);
  });
}
for (const id of ids) {
  // A story of a phone is shot as wide as one.
  const page = id.includes("narrow") ? narrow : wide;
  for (const theme of ["dark", "light"]) {
    const url = `${pathToFileURL(`${build}/iframe.html`)}?id=${id}&viewMode=story&globals=theme:${theme}`;
    await page.goto(url);
    await page.waitForSelector("#storybook-root > *", { state: "attached" });
    // Async workers can declare when their first view is complete.
    await page.waitForSelector('[data-shot-ready="false"]', { state: "detached" });
    // Lets the fakes answer and the Markdown be drawn.
    await page.waitForTimeout(1500);
    const file = `${out}/${id}-${theme}.png`;
    await page.screenshot({ path: file });
    console.log(file);
  }
}
await browser.close();
