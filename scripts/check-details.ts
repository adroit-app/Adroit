// Checks the real panel inside a content pane, from static Storybook files.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
try {
  const page = await (await browser.newContext()).newPage();
  await mkdir("dist/shots", { recursive: true });
  for (const height of [700, 1500, 2000]) {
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
    assert.ok(
      Math.abs(boxes.timeline.bottom - boxes.tree.bottom) <= 1,
      "the timeline must be as tall as its tasks, whatever room the tab has left",
    );
    const head = await page.evaluate(() => {
      const heading = document.querySelector(".timeline-heading");
      return {
        open: heading?.getAttribute("aria-expanded"),
        chevrons: heading?.querySelectorAll(".timeline-chevron svg").length,
      };
    });
    assert.deepEqual(
      head,
      { open: "true", chevrons: 1 },
      "a goal must fold by its heading, with the panel's chevron",
    );
    const goals = await page.evaluate(() =>
      [...document.querySelectorAll(".timeline-tree")].map((tree) => ({
        tasks: [...tree.querySelectorAll(".detail-title")].map((title) => title.textContent),
        said: [...tree.querySelectorAll<HTMLElement>(".timeline-goal-facts p")]
          .filter((line) => line.checkVisibility())
          .map((line) => line.textContent),
      })),
    );
    assert.deepEqual(
      goals[0],
      {
        tasks: ["The step of 7"],
        said: ["Keep the old hosts working.", "One host is left to check."],
      },
      "a goal must say its purpose and result unopened, and list only its steps",
    );
    assert.deepEqual(
      goals[7],
      { tasks: ["The step of 0"], said: [] },
      "a goal with nothing said of it must list only its steps",
    );
    const spacing = await page.evaluate(() => {
      const part = document.querySelector('[data-component="timeline"]');
      const head = part?.querySelector(".details-part-head");
      const title = part?.querySelector(".timeline-heading h4");
      if (!part || !head || !title) throw new Error("no headed timeline");
      return {
        gap: title.getBoundingClientRect().top - head.getBoundingClientRect().bottom,
        lines: [...part.querySelectorAll(".timeline-tree")].map(
          (tree) => getComputedStyle(tree).borderTopWidth,
        ),
      };
    });
    assert.ok(
      spacing.gap <= 10,
      `the first goal must sit close under the heading, not ${spacing.gap}px below it`,
    );
    assert.deepEqual(
      spacing.lines,
      ["0px", ...Array<string>(7).fill("1px")],
      "a line must part one goal from the next, and none stand over the first",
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
  await page.goto(`${base}?id=details-layout--overview-with-no-links&viewMode=story`);
  await page.locator('.details-part[data-component="status"] .session-status').waitFor();
  assert.equal(
    await page.locator('.details-part[data-component="links"]').isVisible(),
    false,
    "an overview must leave a list of no links out",
  );
  await page.goto(`${base}?id=details-layout--asks-its-parent-in-words&viewMode=story`);
  await page.locator(".session-status .state-badge").waitFor();
  for (const width of [260, 340, 480]) {
    const line = await page.evaluate((width) => {
      const status = document.querySelector<HTMLElement>(".session-status");
      if (!status) throw new Error("Missing .session-status");
      status.style.boxSizing = "border-box";
      status.style.width = `${width}px`;
      const badge = status.querySelector(".state-badge");
      const words = document.createRange();
      words.selectNodeContents(badge ?? status);
      const pill = badge?.getBoundingClientRect();
      const text = words.getBoundingClientRect();
      return {
        lines: words.getClientRects().length,
        within: pill && text.left >= pill.left && text.right <= pill.right,
        over: status.scrollWidth - status.clientWidth,
      };
    }, width);
    assert.deepEqual(
      line,
      { lines: 1, within: true, over: 0 },
      `a long state must stay on one line within its badge, ${width}px wide`,
    );
    await page
      .locator(".session-status")
      .screenshot({ path: `dist/shots/details-asks-${width}.png` });
  }
  await page.goto(`${base}?id=details-layout--short-lists&viewMode=story`);
  for (const text of ["Nothing asked yet", "No links yet"]) await page.getByText(text).waitFor();
  await page.locator(".details-list-thumb").waitFor();
  const room = await page.evaluate(() => {
    const area = document.querySelector(".content-pane-details .details-scroll");
    const parts = [...(area?.querySelectorAll<HTMLElement>(".details-part") ?? [])];
    return {
      left:
        (area?.getBoundingClientRect().bottom ?? 0) -
        Math.max(...parts.map((part) => part.getBoundingClientRect().bottom)),
      parts: parts.map((part) => {
        const body = part.querySelector(".details-part-body");
        const content = document.createRange();
        content.selectNodeContents(body?.firstElementChild ?? part);
        return {
          component: part.dataset.component,
          empty:
            (body?.getBoundingClientRect().bottom ?? 0) - content.getBoundingClientRect().bottom,
        };
      }),
    };
  });
  console.log(JSON.stringify(room));
  assert.equal(room.parts.length, 4);
  for (const part of room.parts)
    assert.ok(part.empty < 40, `${part.component} must be only as tall as what it lists`);
  assert.ok(room.left > 100, "the room short lists leave must stay under the last of them");
  await page.locator(".details").screenshot({ path: "dist/shots/details-short-lists.png" });
  await page.goto(`${base}?id=details-layout--several-images&viewMode=story`);
  const thumbs = page.getByRole("button", { name: /^Show image/ });
  await thumbs.last().waitFor();
  const second = await page.locator(".details-list-thumb").last().getAttribute("src");
  const first = await page.locator(".details-list-thumb").first().getAttribute("src");
  await thumbs.last().click();
  const preview = page.getByRole("dialog", { name: "Image" });
  const seen = preview.locator(".canvas img");
  await seen.waitFor();
  assert.equal(await seen.getAttribute("src"), second, "the image clicked must be the one shown");
  assert.ok(
    await preview.getByRole("button", { name: "More" }).isVisible(),
    "the preview must offer what the conversation's own does with an image",
  );
  await page.screenshot({ path: "dist/shots/details-image-preview.png" });
  await page.keyboard.press("ArrowLeft");
  await page.waitForFunction(
    (src) =>
      document
        .querySelector("adroit-image-viewer")
        ?.shadowRoot?.querySelector(".canvas img")
        ?.getAttribute("src") === src,
    first,
    { timeout: 5000 },
  );
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await thumbs.first().focus();
  await page.keyboard.press("Enter");
  await preview.waitFor();
  await page.mouse.click(5, 5);
  await preview.waitFor({ state: "detached" });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(`${base}?id=details-layout--several-images&viewMode=story`);
    // The details are folded away on a phone until asked for; the preview is what is checked.
    await page.locator(".details-list-open").first().dispatchEvent("click");
    const close = preview.getByRole("button", { name: "Close" });
    await close.waitFor();
    const controls = await preview.locator("adroit-image-viewer").evaluate((viewer) => {
      const { left, right } = viewer.getBoundingClientRect();
      return [...(viewer.shadowRoot?.querySelectorAll("header button") ?? [])]
        .map((button) => button.getBoundingClientRect())
        .filter((box) => box.width > 0)
        .map((box) => ({
          within: box.left >= left && box.right <= right,
          finger: Math.min(box.width, box.height) >= 40,
        }));
    });
    assert.ok(
      controls.length > 0 && controls.every((one) => one.within && one.finger),
      `the preview's buttons must all be in reach of a finger on a phone ${width}px wide`,
    );
    await page.screenshot({ path: `dist/shots/details-image-preview-${width}.png` });
    await close.click();
    await preview.waitFor({ state: "detached" });
  }
  await page.setViewportSize({ width: 1100, height: 2000 });
  await page.goto(`${base}?id=details-layout--mixed-in-pane&viewMode=story`);
  await page.waitForSelector(".content-pane-details .timeline-tree");
  const settings = await page.context().newPage();
  await settings.goto(`${base}`);
  const tab = (id: number, title: string, ...components: string[]) => ({
    id,
    title,
    icon: null,
    components: components.map((component) => ({ component })),
  });
  const keep = (...tabs: ReturnType<typeof tab>[]) =>
    settings.evaluate(
      (text) => localStorage.setItem("adroit.panel", text),
      JSON.stringify({ version: 2, tabs, foot: [] }),
    );
  const panel = page.locator(".content-pane-details .details-panel");
  await keep(tab(0, "First", "images"), tab(1, "Second", "timeline"));
  await panel.locator(".panel-tab", { hasText: "Second" }).click();
  await panel.locator(".timeline-tree").first().waitFor();
  assert.equal(
    await panel.locator('[data-component="machine"]').count(),
    0,
    "a component removed in another window must leave the open panel",
  );
  await keep(tab(1, "Renamed", "status"), tab(0, "Second", "images"));
  await panel.locator('[data-component="status"]').waitFor();
  assert.equal(
    await panel.locator(".panel-tab.active").textContent(),
    "Renamed",
    "the chosen tab must stay chosen when it is renamed and moved",
  );
  await keep(tab(1, "Tree", "files", "images"));
  const sender = panel.getByPlaceholder("Find a file");
  await sender.fill("k7f3");
  await keep(tab(1, "Files", "images", "files"));
  await panel.locator('.details-part:last-child[data-component="files"]').waitFor();
  assert.equal(
    await sender.inputValue(),
    "k7f3",
    "what was being typed in a component must outlast a change around it",
  );
  assert.equal(
    (await panel.locator('[data-component="images"] .details-part-count').textContent()) ?? "",
    "1",
    "a component drawn again must still say how many it lists",
  );
  const shows = (on: boolean) =>
    page.evaluate(
      (on) =>
        document
          .querySelector("[data-details-fixture]")
          ?.dispatchEvent(new CustomEvent("fixture-content", { detail: on })),
      on,
    );
  await shows(false);
  // Kept by the session's own window, which gets no storage event.
  await page.evaluate(
    (text) => localStorage.setItem("adroit.panel", text),
    JSON.stringify({ version: 2, tabs: [tab(2, "Only", "timeline")], foot: [] }),
  );
  await shows(true);
  await panel.locator('[data-component="timeline"]').waitFor();
  await settings.close();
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
  await page.goto(`${base}?id=details-layout--open-on-git-hub&viewMode=story&globals=theme:light`);
  const pulls = page.locator('[data-component="extension:adroit.github/pulls"]');
  const again = pulls.getByRole("button", { name: "Ask GitHub again" });
  await again.waitFor();
  const placed = await pulls.evaluate((part) => {
    const box = (selector: string) => {
      const found = part.querySelector(selector);
      if (!found) throw new Error(`Missing ${selector}`);
      return found.getBoundingClientRect();
    };
    const [head, button] = [box(".details-part-head"), box(".contributed-command")];
    return {
      onHeading: button.top >= head.top && button.bottom <= head.bottom + 2,
      fromRight: head.right - button.right,
    };
  });
  assert.ok(
    placed.onHeading && placed.fromRight >= 0 && placed.fromRight < 30,
    `reading again must sit at the right of the heading: ${JSON.stringify(placed)}`,
  );
  await page.setViewportSize({ width: 1000, height: 700 });
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll(".contributed-row:has(> .contributed-mark)")].map((row) => {
      const box = (selector: string) => {
        const found = row.querySelector(selector);
        if (!found) throw new Error(`Missing ${selector}`);
        return found.getBoundingClientRect();
      };
      const [label, mark] = [box(".contributed-label"), box(".contributed-mark svg")];
      const loader = row.querySelector(".contributed-mark.icon-loader svg");
      return {
        wraps: box(".contributed-said").height > label.height * 1.5,
        apart: Math.abs(mark.top + mark.height / 2 - (label.top + label.height / 2)),
        fromRight: row.getBoundingClientRect().right - mark.right,
        ...(loader ? { running: getComputedStyle(loader).animationName } : {}),
      };
    }),
  );
  assert.ok(
    rows.some((row) => row.wraps),
    "a row must be too long for one line for its mark to be put to the test",
  );
  for (const row of rows)
    assert.ok(
      row.apart <= 3 && row.fromRight <= 2,
      `a mark must sit at the right of its row's first line: ${JSON.stringify(row)}`,
    );
  assert.deepEqual(
    rows.flatMap((row) => row.running ?? []),
    ["spin"],
    "the mark of checks still running must turn",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await page
      .locator(".contributed-mark.icon-loader svg")
      .first()
      .evaluate((drawn) => getComputedStyle(drawn).animationName),
    "none",
    "nothing turns for one who asked for less motion",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const turns = () =>
    again.evaluate((button) => {
      const drawn = button.querySelector("svg");
      return drawn ? getComputedStyle(drawn).animationName : "no icon";
    });
  assert.equal(await turns(), "none", "nothing turns before it is asked");
  const words = await pulls.textContent();
  await again.click();
  assert.equal(await turns(), "spin", "the icon must turn while GitHub is asked");
  assert.equal(await pulls.textContent(), words, "asking must put no words in the list");
  await page.mouse.move(0, 0);
  await page.screenshot({ path: "dist/shots/asking-github.png" });
  await page.waitForFunction(
    () => !document.querySelector(".contributed-command[aria-busy]"),
    undefined,
    { timeout: 10_000 },
  );
  assert.equal(await turns(), "none", "the icon must rest once it is answered");
  assert.equal(await pulls.textContent(), words, "nothing must be left said once it is answered");

  const files = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const begin = async () => {
    await files.goto(
      `${pathToFileURL(resolve("dist/storybook/iframe.html"))}?id=details-layout--files-beside-session&viewMode=story&globals=theme:light`,
    );
    await listed.nth(1).waitFor();
  };
  const listed = files.locator(".files button.file[data-path]");
  const opens = async (expected: string, why: string) => {
    assert.equal(await files.locator(".layout-shown").textContent(), expected, why);
    assert.equal(await listed.first().isVisible(), true, `the files stay beside it: ${why}`);
  };
  await begin();
  const [a, b] = (await listed.evaluateAll((all) =>
    all.map((one) => (one as HTMLElement).dataset.path?.split("/").at(-1)),
  )) as [string, string];
  await files.getByLabel("Prompt").fill("not yet sent");
  await listed.nth(0).click();
  await opens(`*${a}`, "a click opens the file in place of the session");
  await listed.nth(1).click();
  await opens(`*${b}`, "a click on another file replaces the first");
  await files.getByRole("button", { name: "Back to the session" }).click();
  await opens("*session", "the file leads back to the session in the same pane");
  assert.equal(
    await files.getByLabel("Prompt").inputValue(),
    "not yet sent",
    "the session is the one left, as it was",
  );
  await listed.nth(0).click({ modifiers: ["Shift"] });
  await opens(`session *${a}`, "a click with Shift opens a tab");
  assert.equal(
    await files.evaluate(() => getSelection()?.toString()),
    "",
    "a click with Shift selects no text",
  );
  await listed.nth(1).click();
  await opens(`session *${b}`, "a click replaces the file opened in the tab");

  await begin();
  await listed.nth(0).focus();
  await files.keyboard.press("Enter");
  await opens(`*${a}`, "Enter opens the file in place of the session");
  await listed.nth(1).focus();
  await files.keyboard.press("Shift+Enter");
  await opens(`${a} *${b}`, "Shift+Enter opens a tab");

  await begin();
  await listed.nth(0).click({ button: "right" });
  await files.getByRole("menuitem", { name: "Open in new tab" }).click();
  await opens(`session *${a}`, "the row's menu opens a tab");
  await files.getByRole("tab", { name: "session" }).click();
  await listed.nth(1).click({ button: "right" });
  await files.getByRole("menuitem", { name: "Open", exact: true }).click();
  await opens(`*${b} ${a}`, "the row's menu opens in place");
  await files.getByRole("button", { name: "Read the layout back" }).click();
  await listed.nth(1).waitFor();
  await opens(`*${b} ${a}`, "a layout read back keeps the session behind the file");
  await files.getByRole("button", { name: "Close the pane" }).click();
  await opens(`*session ${a}`, "closing the file opens the session again");
  await files.close();
  console.log("Details layout checks passed");
} finally {
  await browser.close();
}
