// Screenshots every story of the static Storybook build in both themes,
// opened from disk: Playwright drives Chromium over a pipe, so no port opens.
// Usage: bun scripts/shots.ts [story-id-substring...]
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { openStories, report, storyViews } from "./stories.ts";

const out = resolve("dist/shots");
mkdirSync(out, { recursive: true });

const views = storyViews(process.argv.slice(2));
const failures = await openStories(views, async (page, { id, theme }) => {
  // Async workers can declare when their first view is complete.
  await page.waitForSelector('[data-shot-ready="false"]', { state: "detached" });
  // Lets the fakes answer and the Markdown be drawn.
  await page.waitForTimeout(1500);
  const file = `${out}/${id}-${theme}.png`;
  await page.screenshot({ path: file });
  console.log(file);
});
report(views, failures);
