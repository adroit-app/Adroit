import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const dialog = "dialog.command-picker";
const chooser = "dialog.folders";
const query = `${dialog} input[aria-label="Find a session or folder"]`;
const paths = (folder: string) => {
  const first = join(folder, "root-a"),
    second = join(folder, "root-b");
  return {
    first,
    second,
    childA: join(first, "offers-alpha-visible"),
    childB: join(second, "offers-beta-visible"),
    hidden: join(first, ".offers-alpha-hidden"),
    file: join(first, "offers-alpha-file.txt"),
    missing: join(folder, "missing-root"),
  };
};
async function show(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  const mac = await b.page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
  await b.page.keyboard.press(mac ? "Meta+p" : "Control+Shift+p");
  await b.page.locator(dialog).waitFor();
  await b.page.locator(query).fill("offers-");
}
async function offered(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  return b.page
    .locator(dialog)
    .getByRole("option")
    .evaluateAll((nodes) =>
      nodes.map((node) => ({ key: (node as HTMLElement).dataset.key, text: node.textContent })),
    );
}
const option = (path: string) =>
  `${dialog} [role="option"][data-key=${JSON.stringify(`folder:${path}`)}]`;
const where = '.content-pane input[aria-label="Starts in"]';
async function draftAt(d: DaemonCase, cwd: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.waitForFunction(
    (expected) =>
      document.querySelector<HTMLInputElement>('.content-pane input[aria-label="Starts in"]')
        ?.value === expected,
    cwd,
    { timeout: 10000 },
  );
  expect(await b.page.locator(where).inputValue()).toBe(cwd);
}

export default scenario("daemon-picker-live-work-roots", {
  tags: ["picker", "folders", "browser", "daemon"],
  timeout: 120000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-picker-roots", {
        picker: async (folder) => {
          const p = paths(folder);
          await Promise.all([
            mkdir(p.childA, { recursive: true }),
            mkdir(p.childB, { recursive: true }),
            mkdir(p.hidden, { recursive: true }),
          ]);
          await writeFile(p.file, "Only directories are offered.\n");
          return { roots: [p.first], ghq: false };
        },
      }),
    { timeout: 90000 },
  )
  .step(
    "Offer a configured root's visible child without a session or ghq repository",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>,
        p = paths(d.folder);
      const pid = d.children[0].pid as number;
      await show(d);
      await b.page.locator(option(p.childA)).waitFor();
      const initial = await offered(d);
      b.evidence.initial = { paths: p, pid, initial };
      const keys = initial.map((row) => row.key);
      expect(keys)
        .toContain(`folder:${p.childA}`)
        .not.toContain(`folder:${p.hidden}`)
        .not.toContain(`folder:${p.file}`)
        .not.toContain(`folder:${p.childB}`);
      expect(initial.every((row) => row.key?.startsWith("folder:"))).toBe(true);
      await d.capture("daemon-picker-configured-root");
      await b.page.locator(option(p.childA)).focus();
      await b.page.keyboard.press("Enter");
      await b.page.locator(dialog).waitFor({ state: "hidden" });
      await b.page.locator(where).waitFor();
      await draftAt(d, p.childA);
      await show(d);
      await b.page
        .locator(dialog)
        .getByRole("button", { name: "Browse folders…", exact: true })
        .click();
      await b.page
        .locator(chooser)
        .getByRole("heading", { name: "Work folders", exact: true })
        .waitFor();
      await b.page
        .locator(`${chooser} .places`)
        .getByRole("button", { name: p.first, exact: true })
        .waitFor();
      expect(
        await b.page
          .locator(`${chooser} .places`)
          .getByRole("button", { name: p.childA, exact: true })
          .count(),
      ).toBe(1);
      const rootEntry = b.page.locator(`${chooser} .places li`).filter({
        has: b.page.getByRole("button", { name: p.first, exact: true }),
      });
      await rootEntry.getByRole("button", { name: "Browse", exact: true }).click();
      await b.page.locator(`${chooser} .walker .path`).filter({ hasText: p.first }).waitFor();
      expect(await b.page.locator(`${chooser} .walker .path`).textContent()).toBe(p.first);
      expect(
        await b.page
          .locator(`${chooser} .walker`)
          .getByRole("button", { name: "offers-alpha-visible/", exact: true })
          .count(),
      ).toBe(1);
      b.evidence.browsedRoot = {
        path: await b.page.locator(`${chooser} .walker .path`).textContent(),
        children: await b.page.locator(`${chooser} .walker .entry`).allTextContents(),
      };
      await d.capture("daemon-picker-work-folder-chooser");
      await b.page
        .locator(`${chooser} .places`)
        .getByRole("button", { name: p.first, exact: true })
        .click();
      await draftAt(d, p.first);
      expect(b.errors).toHaveLength(0);
      return { p, pid };
    },
  )
  .step(
    "Reread only the owned settings file on the next open and tolerate another missing root",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>,
        { p, pid } = previous;
      const before = await readFile(d.settings, "utf8");
      const common = before.replace(/\n?\[picker\][\s\S]*$/, "");
      await writeFile(
        d.settings,
        `${common}\n[picker]\nroots = ${JSON.stringify([p.second, p.missing])}\nghq = false\n`,
      );
      expect(await d.processExists(pid)).toBe(true);
      await show(d);
      await b.page.locator(option(p.childB)).waitFor();
      const updated = await offered(d);
      b.evidence.updated = { pid, updated, settings: d.settings };
      const keys = updated.map((row) => row.key);
      expect(keys)
        .toContain(`folder:${p.childB}`)
        .not.toContain(`folder:${p.childA}`)
        .not.toContain(`folder:${p.hidden}`)
        .not.toContain(`folder:${p.file}`);
      expect(d.children[0].pid).toBe(pid);
      expect(await d.processExists(pid)).toBe(true);
      await d.capture("daemon-picker-roots-live-reloaded");
      await b.page.locator(option(p.childB)).focus();
      await b.page.keyboard.press("Enter");
      await b.page.locator(dialog).waitFor({ state: "hidden" });
      await draftAt(d, p.childB);
      await b.page.getByRole("button", { name: "Choose…", exact: true }).click();
      await b.page
        .locator(`${chooser} .places`)
        .getByRole("button", { name: p.second, exact: true })
        .waitFor();
      expect(
        await b.page
          .locator(`${chooser} .places`)
          .getByRole("button", { name: p.first, exact: true })
          .count(),
      ).toBe(0);
      await b.page.locator(chooser).getByRole("button", { name: "Cancel", exact: true }).click();
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
