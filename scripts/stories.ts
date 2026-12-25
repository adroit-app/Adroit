// Opens the stories of the static Storybook build from disk, each in both
// themes, and tells how Storybook says each one ended.
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright";

declare global {
  var __STORYBOOK_ADDONS_CHANNEL__: { last(event: string): unknown[] | undefined } | undefined;
}

const build = resolve("dist/storybook");
/** How long a story may take to be drawn and played. */
const LIMIT_MS = 30_000;

export type StoryView = { id: string; theme: "dark" | "light" };
export type StoryFailure = StoryView & { problems: string[] };

/** The stories whose ids hold one of `filters`, or all of them, in both themes. */
export function storyViews(filters: string[]): StoryView[] {
  const index = JSON.parse(readFileSync(`${build}/index.json`, "utf8")) as {
    entries: Record<string, { id: string; type: string }>;
  };
  return Object.values(index.entries)
    .filter((entry) => entry.type === "story")
    .map((entry) => entry.id)
    .filter((id) => filters.length === 0 || filters.some((filter) => id.includes(filter)))
    .flatMap((id) => [
      { id, theme: "dark" as const },
      { id, theme: "light" as const },
    ]);
}

/**
 * Opens every one of `views`, several at a time, hands each to `visit` once its
 * play ended, and returns those that did not end well.
 */
export async function openStories(
  views: StoryView[],
  visit: (page: Page, view: StoryView) => Promise<void> = async () => {},
): Promise<StoryFailure[]> {
  const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
  const failures: StoryFailure[] = [];
  const waiting = views.values();
  const work = async () => {
    // Opening a page costs as much as a story does, so one goes on to the next
    // story, unless a story left something there for it to find.
    let page: Page | undefined;
    for (const view of waiting) {
      page ??= await browser.newPage();
      // A story of a phone is shown as wide as one.
      await page.setViewportSize(
        view.id.includes("narrow") ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      );
      const problems = await opened(page, view);
      if (problems.length > 0) failures.push({ ...view, problems });
      await visit(page, view);
      if (problems.length > 0 || (await page.evaluate(storesAnything))) {
        await page.close();
        page = undefined;
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(availableParallelism(), 8) }, work));
  } finally {
    await browser.close();
  }
  return failures;
}

async function storesAnything(): Promise<boolean> {
  return (
    localStorage.length > 0 || sessionStorage.length > 0 || (await indexedDB.databases()).length > 0
  );
}

/** Prints `failures` and makes the process fail when there are any. */
export function report(views: StoryView[], failures: StoryFailure[]): void {
  for (const { id, theme, problems } of failures) {
    console.error(`story failed: ${id} (${theme})`);
    for (const problem of problems) console.error(problem.replace(/^/gm, "  "));
  }
  if (failures.length > 0) process.exitCode = 1;
  console.log(`${views.length - failures.length} of ${views.length} story views ended well`);
}

/** Opens `view` and waits for its play to end; returns what went wrong. */
async function opened(page: Page, { id, theme }: StoryView): Promise<string[]> {
  const uncaught: string[] = [];
  const caught = (error: Error) => uncaught.push(`uncaught: ${error.stack ?? error.message}`);
  page.on("pageerror", caught);
  await page.goto(
    `${pathToFileURL(`${build}/iframe.html`)}?id=${id}&viewMode=story&globals=theme:${theme}`,
  );
  // Read from Storybook's own events, not from the console, where a story that
  // shows a failure on purpose may write errors too.
  const ended = await page
    .waitForFunction(
      () => {
        const channel = globalThis.__STORYBOOK_ADDONS_CHANNEL__;
        const finished = channel?.last("storyFinished")?.[0] as { status: string } | undefined;
        // An error shown in place of the story leaves the status a success, and
        // a story that cannot be loaded never finishes.
        const errors = [
          "playFunctionThrewException",
          "unhandledErrorsWhilePlaying",
          "storyThrewException",
          "storyErrored",
          "storyMissing",
          "configError",
        ].flatMap((event) => {
          const args = channel?.last(event);
          if (!args) return [];
          const told = args.flat() as ({ stack?: string; message?: string } | undefined)[];
          return told.map(
            (one) => `${event}: ${one?.stack ?? one?.message ?? JSON.stringify(one) ?? ""}`,
          );
        });
        if (errors.length > 0) return errors;
        if (!finished) return undefined;
        return finished.status === "success" ? [] : [`storyFinished: ${finished.status}`];
      },
      undefined,
      { timeout: LIMIT_MS },
    )
    .then((handle) => handle.jsonValue())
    .catch((error: Error) => [`did not end: ${error.message}`]);
  page.off("pageerror", caught);
  return [...(ended ?? []), ...uncaught, ...(await page.evaluate(plainButtons))];
}

/** The buttons in sight that no rule draws, by the border only the browser's own have. */
function plainButtons(): string[] {
  return [...document.querySelectorAll("button")]
    .filter((one) => one.checkVisibility() && getComputedStyle(one).borderStyle === "outset")
    .map((one) => `drawn as the browser's own button: ${one.outerHTML.slice(0, 200)}`);
}
