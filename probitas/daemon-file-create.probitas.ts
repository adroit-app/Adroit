import { access, lstat, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const fixture = fileURLToPath(new URL("./peer-queue-agent.pl", import.meta.url));
const keptBytes = "EXISTING_BYTES 日本語\nDo not overwrite this fixture.\n";
const outsideBytes = "OUTSIDE_BYTES 日本語\nOnly this owned sibling must remain here.\n";
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const base = (d: DaemonCase) => join(d.worktree, "base");
const outside = (d: DaemonCase) => join(d.folder, "outside-sibling");
const files = (d: DaemonCase) =>
  (d.browser as NonNullable<typeof d.browser>).page.locator(".details > .details-own .files");
const row = (d: DaemonCase, path: string) => files(d).locator(`.list-row[title="${path}"]`);
async function showCreated(d: DaemonCase, path: string, requireFocus = false) {
  const b = d.browser as NonNullable<typeof d.browser>;
  const parts = requireFocus ? [] : relative(d.worktree, dirname(path)).split("/").filter(Boolean);
  let parent = d.worktree;
  for (const part of parts) {
    parent = join(parent, part);
    const folder = row(d, parent);
    await folder.waitFor({ state: "visible", timeout: 15000 });
    if (!(await folder.getAttribute("class"))?.split(" ").includes("open")) await folder.click();
  }
  const created = row(d, path);
  await created.waitFor({ state: "visible", timeout: 15000 });
  if (requireFocus)
    await d.until(async () => created.evaluate((node) => document.activeElement === node));
  expect(await created.getAttribute("data-path")).toBe(path);
  return {
    path,
    visible: true,
    focused: await created.evaluate((node) => document.activeElement === node),
    hash: new URL(b.page.url()).hash,
  };
}
async function create(
  d: DaemonCase,
  kind: "file" | "directory",
  name: string,
  path: string,
  directory: boolean,
  focused?: string,
  requireFocus = false,
  shortcut?: "N" | "K",
) {
  const view = files(d);
  if (focused) await row(d, focused).focus();
  if (shortcut !== undefined) {
    expect(focused).not.toBe(undefined);
    const b = d.browser as NonNullable<typeof d.browser>;
    await b.page.evaluate(() => {
      const describe = () => ({
        tag: document.activeElement?.tagName,
        path: document.activeElement?.getAttribute("data-path"),
        label: document.activeElement?.getAttribute("aria-label"),
      });
      const events: {
        key: string;
        code: string;
        shiftKey: boolean;
        defaultPrevented: boolean;
        before: ReturnType<typeof describe>;
        after?: ReturnType<typeof describe>;
      }[] = [];
      let settle!: () => void;
      const settled = new Promise<void>((resolve) => {
        settle = resolve;
      });
      const listener = (event: KeyboardEvent) => {
        const entry = {
          key: event.key,
          code: event.code,
          shiftKey: event.shiftKey,
          defaultPrevented: event.defaultPrevented,
          before: describe(),
        };
        events.push(entry);
        setTimeout(() => {
          Object.assign(entry, { defaultPrevented: event.defaultPrevented, after: describe() });
          settle();
        }, 0);
      };
      document.addEventListener("keydown", listener, true);
      Object.assign(window, {
        __fileCreateKeyTrace: {
          events,
          settled,
          stop: () => document.removeEventListener("keydown", listener, true),
        },
      });
    });
    // Playwright's single-character key is case-sensitive; lowercase aliases do not inherit Shift's key value.
    await row(d, focused as string)
      .press(shortcut)
      .finally(async () => {
        const observed = await b.page.evaluate(async () => {
          const scope = window as typeof window & {
            __fileCreateKeyTrace?: { events: unknown[]; settled: Promise<void>; stop(): void };
          };
          const trace = scope.__fileCreateKeyTrace;
          trace?.stop();
          if (trace?.events.length) await trace.settled;
          delete scope.__fileCreateKeyTrace;
          return trace?.events ?? [];
        });
        const diagnostics = (b.evidence.shortcutDiagnostics ?? []) as unknown[];
        diagnostics.push({ shortcut, focusedPath: focused, observed });
        b.evidence.shortcutDiagnostics = diagnostics;
      });
  } else
    await view
      .getByRole("button", { name: kind === "file" ? "New file" : "New directory", exact: true })
      .click({ timeout: 5000 });
  const input = view.getByRole("textbox", { name: "Name", exact: true });
  await input.waitFor({ state: "visible", timeout: 5000 });
  expect(await input.inputValue()).toBe("");
  await input.fill(name);
  await view.getByRole("button", { name: "Create", exact: true }).click();
  await input.waitFor({ state: "hidden", timeout: 10000 });
  await d.until(async () =>
    lstat(path).then(
      (stat) => (directory ? stat.isDirectory() : stat.isFile()),
      () => false,
    ),
  );
  if (!directory) expect(await readFile(path, "utf8")).toBe("");
  return {
    name,
    kind,
    shortcut: shortcut ?? null,
    directory,
    focusedBase: focused ?? null,
    ...(await showCreated(d, path, requireFocus)),
  };
}
async function refuse(d: DaemonCase, name: string) {
  const view = files(d);
  await row(d, base(d)).focus();
  await view.getByRole("button", { name: "New file", exact: true }).click();
  const input = view.getByRole("textbox", { name: "Name", exact: true });
  await input.fill(name);
  expect(await input.inputValue()).toBe(name);
  await view.getByRole("button", { name: "Create", exact: true }).click();
  const problem = view.getByRole("alert");
  await problem.waitFor({ state: "visible", timeout: 10000 });
  expect((await problem.textContent())?.length ?? 0).toBeGreaterThan(0);
  expect(await input.inputValue()).toBe(name);
  const refusal = { name, reason: await problem.textContent(), typedNameRetained: true };
  await view.getByRole("button", { name: "Cancel", exact: true }).click();
  await input.waitFor({ state: "hidden" });
  return refusal;
}
export default scenario("files-create-owned-paths-without-overwrite-or-traversal", {
  tags: ["files", "create", "browser", "daemon"],
  timeout: 180000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-file-create", {
        agent: {
          name: "file-create-test",
          acpSdk: "5.6.1",
          command: (folder) => ["perl", fixture, join(folder, "file-create-agent.jsonl"), folder],
        },
        picker: () => ({ roots: [], ghq: false }),
        prepare: async (d) => {
          await mkdir(base(d));
          await mkdir(outside(d));
          await writeFile(join(base(d), "seed.txt"), keptBytes);
          await writeFile(join(outside(d), "anchor.txt"), outsideBytes);
          await symlink(outside(d), join(base(d), "link"));
        },
      }),
    { timeout: 90000 },
  )
  .step(
    "Create and reveal owned Unicode paths, retain collisions and invalid names, and keep outside fixtures unchanged",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.evaluate((cwd) => {
        location.hash = `#/new/${encodeURIComponent(cwd)}`;
      }, d.worktree);
      await b.page.locator(".content-pane .draft-input").fill("FILE_CREATE_SESSION_READY 日本語");
      await b.page
        .locator(".content-pane")
        .getByRole("button", { name: "Start the session", exact: true })
        .click();
      await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
      const session = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
      await b.page.locator(".content-pane adroit-chat textarea").waitFor();
      await b.page
        .locator(".details > .details-own")
        .getByRole("tab", { name: "Files", exact: true })
        .click();
      await row(d, base(d)).waitFor({ state: "visible", timeout: 15000 });
      const successes = [];
      successes.push(
        await create(d, "file", "root-created.txt", join(d.worktree, "root-created.txt"), false),
      );
      successes.push(
        await create(
          d,
          "file",
          "日本語/新規.txt",
          join(base(d), "日本語", "新規.txt"),
          false,
          base(d),
          true,
          "N",
        ),
      );
      successes.push(
        await create(
          d,
          "directory",
          "nested-dir/子",
          join(base(d), "nested-dir", "子"),
          true,
          base(d),
          false,
          "K",
        ),
      );
      successes.push(
        await create(
          d,
          "file",
          "trailing-folder/",
          join(base(d), "trailing-folder"),
          true,
          base(d),
        ),
      );
      successes.push(
        await create(
          d,
          "directory",
          "button-directory",
          join(base(d), "button-directory"),
          true,
          base(d),
        ),
      );
      await row(d, join(base(d), "seed.txt")).waitFor({ state: "visible" });
      successes.push(
        await create(
          d,
          "file",
          "from-file-parent.txt",
          join(base(d), "from-file-parent.txt"),
          false,
          join(base(d), "seed.txt"),
        ),
      );
      expect(new URL(b.page.url()).hash).toBe(`#/session/${session}`);
      const refusals = [];
      refusals.push(await refuse(d, "seed.txt"));
      expect(await readFile(join(base(d), "seed.txt"), "utf8")).toBe(keptBytes);
      for (const name of [
        "../escaped.txt",
        join(outside(d), "absolute.txt"),
        "bad\0name",
        "link/escaped.txt",
      ])
        refusals.push(await refuse(d, name));
      expect(await exists(join(d.worktree, "escaped.txt"))).toBe(false);
      expect(await readdir(outside(d))).toEqual(["anchor.txt"]);
      expect(await readFile(join(outside(d), "anchor.txt"), "utf8")).toBe(outsideBytes);
      expect(await readFile(join(base(d), "seed.txt"), "utf8")).toBe(keptBytes);
      await row(d, base(d)).focus();
      await files(d).getByRole("button", { name: "New file", exact: true }).click();
      const name = files(d).getByRole("textbox", { name: "Name", exact: true });
      await name.fill("cancelled/child.txt");
      await files(d).getByRole("button", { name: "Cancel", exact: true }).click();
      await name.waitFor({ state: "hidden" });
      expect(await exists(join(base(d), "cancelled"))).toBe(false);
      b.evidence.created = successes;
      b.evidence.refused = refusals;
      b.evidence.safety = {
        existingFileUnchanged: true,
        outsideUnchanged: true,
        cancelCreatedNothing: true,
        outside: outside(d),
        base: base(d),
      };
      await d.capture("daemon-file-create-results");
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
