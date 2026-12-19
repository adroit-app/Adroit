// Phone workflows use the same static views as the desktop, without a server.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
const failures: string[] = [];
const readings: unknown[] = [];
try {
  await mkdir("dist/shots/workflows", { recursive: true });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const base = pathToFileURL(resolve("dist/storybook/iframe.html"));
  const open = async (story: string) => {
    await page.goto(`${base}?id=${story}&viewMode=story&globals=theme:light`);
    await page.locator(".app, .pair-page, dialog[open]").first().waitFor();
    await page.waitForTimeout(100);
  };
  const stories = [
    "page--start",
    "page--session-with-overview",
    "page--settings-general",
    "page--settings-appearance",
    "page--settings-window",
    "page--settings-keys",
    "page--settings-profiles-native",
    "page--settings-details-panel",
    "page--settings-connections",
    "content--tabs-overflowing",
    "screens--choosing-a-folder",
    "screens--key-list",
  ];
  for (const size of [
    { width: 320, height: 568 },
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize(size);
    for (const story of stories) {
      await open(story);
      const measurements = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth,
        viewport: innerWidth,
        contentOverflows: [
          ...document.querySelectorAll<HTMLElement>(
            ".settings-pane, .content-pane-body, dialog[open]",
          ),
        ]
          .filter(
            (one) =>
              one.getClientRects().length &&
              one.clientWidth > 0 &&
              one.scrollWidth > one.clientWidth + 1,
          )
          .map((one) => ({
            name: one.className,
            width: one.clientWidth,
            content: one.scrollWidth,
          })),
        buttons: [
          ...document.querySelectorAll<HTMLElement>(
            ".settings-page .button, .profiles-button, .view-action, .view-close, .content-tab-close, dialog.folders .actions button",
          ),
        ]
          .filter((one) => one.getClientRects().length && !one.closest("[hidden]"))
          .map((one) => ({
            text: one.getAttribute("title") ?? one.textContent?.trim(),
            width: one.getBoundingClientRect().width,
            height: one.getBoundingClientRect().height,
          })),
      }));
      readings.push({ size, story, ...measurements });
      if (measurements.page > size.width) failures.push(`${story} overflows at ${size.width}`);
      if (measurements.contentOverflows.length)
        failures.push(
          `${story} has clipped content at ${size.width}: ${JSON.stringify(measurements.contentOverflows)}`,
        );
      const small = measurements.buttons.filter((one) => one.width < 44 || one.height < 44);
      if (small.length)
        failures.push(`${story} has small targets at ${size.width}: ${JSON.stringify(small)}`);
      if (size.width === 390) await page.screenshot({ path: `dist/shots/workflows/${story}.png` });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await open("page--settings-menu");
  assert.equal(
    await page.locator(".settings-nav").isVisible(),
    true,
    "phone settings must open as an accessible category list",
  );
  await page.getByRole("link", { name: "Appearance", exact: true }).click();
  assert.ok(await page.evaluate(() => location.hash.endsWith("/settings/appearance")));
  await open("page--settings-general");
  assert.equal(
    await page.getByRole("link", { name: "Back to settings", exact: true }).isVisible(),
    true,
  );
  assert.equal(await page.getByRole("link", { name: "Done", exact: true }).isVisible(), true);
  const scratchField = page.getByRole("textbox", { name: "Scratch folder", exact: true });
  const fieldBox = await scratchField.boundingBox();
  assert.ok(fieldBox && fieldBox.width > 300, "phone setting fields must use the available width");
  await open("page--settings-details-touch");
  assert.equal(
    await page.locator(".dl-preview").isVisible(),
    false,
    "phone layout settings must start with controls rather than a large preview",
  );
  await page.getByRole("button", { name: "Machine, placed", exact: true }).click();
  const placedMachine = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("adroit.panel") ?? "{}"),
  );
  assert.ok(
    placedMachine.foot?.some((entry: { component: string }) => entry.component === "machine"),
    "tapping an existing component must edit it without moving it out of Foot",
  );
  await page.getByRole("button", { name: "Show preview", exact: true }).click();
  assert.equal(await page.locator(".dl-preview").isVisible(), true);
  await open("page--settings-general");
  const toggle = page.locator("input.switch").first();
  const beforeToggle = await toggle.isChecked();
  await page
    .locator(".settings-row")
    .filter({ has: page.locator("input.switch") })
    .first()
    .locator(".settings-row-name")
    .tap();
  if ((await toggle.isChecked()) === beforeToggle)
    failures.push("a setting's label must toggle its switch");
  await page.setViewportSize({ width: 1280, height: 844 });
  await open("content--tabs-and-splits");
  await page.getByRole("button", { name: "Split beside", exact: true }).click();
  await page.getByRole("button", { name: "Show file in pane", exact: true }).click();
  await page.waitForTimeout(50);
  const split = JSON.parse((await page.locator(".layout-state").textContent()) ?? "{}");
  await page.setViewportSize({ width: 390, height: 844 });
  const panes = page.locator(".content-pane:visible");
  // What is still shown when this gives up is judged below, with the rest.
  await panes
    .nth(1)
    .waitFor({ state: "detached", timeout: 2000 })
    .catch(() => {});
  if ((await panes.count()) !== 1)
    failures.push("phone splits must show one full-width pane at a time");
  if (await page.locator('.content-parking [data-active="true"]').count())
    failures.push("a parked phone pane must not stay active");
  const panePicker = page.getByRole("combobox", { name: "Visible pane", exact: true });
  if (!(await panePicker.count())) failures.push("phone split panes need a touch switcher");
  else {
    const values = await panePicker
      .locator("option")
      .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
    await panePicker.selectOption(
      values.find(
        (value) =>
          value !== split.tabs.find((tab: { id: string }) => tab.id === split.active).focused,
      ) ??
        values[0] ??
        "",
    );
  }
  await page.locator('.content-tab[data-tab-id="t1"] .content-tab-label').tap();
  await page.waitForTimeout(50);
  await page.locator('.content-tab[data-tab-id="t2"] .content-tab-label').tap();
  if (await page.evaluate(() => document.activeElement?.tagName === "TEXTAREA"))
    failures.push("touch tab switching must not open the input keyboard");
  await page.locator('.content-tab[data-tab-id="t2"]').focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  assert.equal(
    await page.evaluate(() => document.activeElement?.tagName === "TEXTAREA"),
    true,
    "keyboard navigation can still enter the view",
  );
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.waitForTimeout(50);
  const restored = JSON.parse((await page.locator(".layout-state").textContent()) ?? "{}");
  assert.deepEqual(
    restored.tabs.map((tab: { root: unknown }) => tab.root),
    split.tabs.map((tab: { root: unknown }) => tab.root),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.content-tab[data-tab-id="t2"] .content-tab-label').tap();
  assert.equal(
    await page.getByRole("button", { name: "Arrange panes", exact: true }).isVisible(),
    false,
    "phones must not offer pane arrangement",
  );
  assert.equal(
    await page.getByRole("button", { name: "Split right", exact: true }).isVisible(),
    false,
  );
  assert.equal(
    await page.locator(".content-pane:visible .content-pane-menu").isVisible(),
    false,
    "an empty layout-only window menu must disappear on phones",
  );
  assert.equal(await page.getByRole("menuitem", { name: "Split right", exact: true }).count(), 0);
  assert.equal(await page.getByRole("menuitem", { name: "Split below", exact: true }).count(), 0);
  await page.keyboard.press("Escape");
  const beforePhoneSplit = JSON.parse((await page.locator(".layout-state").textContent()) ?? "{}");
  await page
    .getByRole("button", { name: "Split beside", exact: true, includeHidden: true })
    .evaluate((button) => (button as HTMLButtonElement).click());
  await page
    .getByRole("button", { name: "Widen", exact: true, includeHidden: true })
    .evaluate((button) => (button as HTMLButtonElement).click());
  assert.deepEqual(
    JSON.parse((await page.locator(".layout-state").textContent()) ?? "{}"),
    beforePhoneSplit,
    "phone layout commands must not alter the saved desktop split",
  );
  assert.equal(await panePicker.locator("option").count(), 2);
  await page.screenshot({ path: "dist/shots/workflows/phone-single-view.png" });
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.getByRole("button", { name: "Split beside", exact: true }).click();
  assert.equal(
    await page.locator(".content-pane:visible").count(),
    3,
    "desktop split commands must keep working after returning from a phone layout",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await open("pairing--connected-window");
  await page.getByRole("button", { name: "Review pairing", exact: true }).click();
  await page.getByRole("button", { name: "Allow pairing", exact: true }).click();
  await page.getByRole("textbox", { name: "Code shown on iPhone" }).waitFor();
  await page.getByRole("textbox", { name: "Code shown on iPhone" }).focus();
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--safe-top", "47px");
    document.documentElement.style.setProperty("--safe-bottom", "34px");
    const viewport = window.visualViewport;
    if (!viewport) throw new Error("missing visual viewport");
    Object.defineProperty(viewport, "height", { value: 420, configurable: true });
    viewport.dispatchEvent(new Event("resize"));
  });
  const dialog = await page.locator("dialog[open]").boundingBox();
  if (!dialog || dialog.y < 47 || dialog.y + dialog.height > 386)
    failures.push(`pairing dialog hides behind the keyboard: ${JSON.stringify(dialog)}`);
  const field = await page.getByRole("textbox", { name: "Code shown on iPhone" }).boundingBox();
  if (!field || field.y < 47 || field.y + field.height > 386)
    failures.push(
      `focused pairing code is outside the keyboard viewport: ${JSON.stringify(field)}`,
    );
  await page.screenshot({ path: "dist/shots/workflows/pairing-keyboard.png" });
  await writeFile(
    "dist/shots/workflows/audit.json",
    JSON.stringify({ readings, failures }, null, 2),
  );
  assert.deepEqual(failures, []);
  console.log("Phone workflow, touch target, settings navigation and keyboard checks passed");
} finally {
  await browser.close();
}
