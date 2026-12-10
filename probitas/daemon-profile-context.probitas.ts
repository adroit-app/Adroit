import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const fixture = fileURLToPath(new URL("./profile-context-agent.pl", import.meta.url));
const kept = "profile-kept-shared";
const profile = "profile-context-test";
const draftInput = ".content-pane .draft-input";
const start = '.content-pane button[aria-label="Start the session"]';
type Event = {
  phase: string;
  account: string;
  pid: number;
  session?: string;
  cwd?: string;
  initial?: unknown[];
  values?: Record<string, unknown>;
  prompt?: { type: string; text?: string }[];
};
async function events(d: DaemonCase): Promise<Event[]> {
  return (await readFile(join(d.folder, "profile-context-events.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function open(name: string) {
  return DaemonCase.open(`daemon-profile-context-${name}`, {
    agent: {
      name: profile,
      acpSdk: "5.6.1",
      command: (folder) => ["perl", fixture, folder, join(folder, "account-A")],
    },
    picker: () => ({ roots: [], ghq: false }),
    prepare: async (d) => {
      await mkdir(join(d.folder, "account-A"));
      await mkdir(join(d.folder, "account-B"));
    },
  });
}
async function draft(d: DaemonCase, account: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.evaluate((cwd) => {
    location.hash = `#/new/${encodeURIComponent(cwd)}`;
  }, d.worktree);
  await b.page.locator(draftInput).waitFor();
  expect(await b.page.locator('.content-pane select[aria-label="Agent setup"]').inputValue()).toBe(
    profile,
  );
  const continues = b.page.locator('.content-pane select[aria-label="Continues"]');
  await b.page.waitForFunction(
    ({ kept, account }) => {
      const select = document.querySelector<HTMLSelectElement>(
        '.content-pane select[aria-label="Continues"]',
      );
      return Array.from(select?.options ?? []).some(
        (one) => one.value === kept && one.textContent === `Kept ${account} 日本語`,
      );
    },
    { kept, account },
    { timeout: 15000 },
  );
  await continues.selectOption(kept);
  await b.page.locator(".content-pane").getByLabel(`Model ${account}`, { exact: true }).waitFor();
  await d.until(async () => b.page.locator(start).isEnabled());
  await d.until(async () =>
    (await events(d)).some(
      (one) => one.phase === "options" && one.account === account && one.session === kept,
    ),
  );
  expect(await continues.inputValue()).toBe(kept);
}
async function submit(d: DaemonCase, account: string, text: string, chosen: boolean) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.locator(draftInput).fill(text);
  await b.page.locator(start).click();
  await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
  await b.page.locator(".content-pane adroit-chat textarea").waitFor();
  await d.until(async () =>
    (await events(d)).some(
      (one) =>
        one.phase === "prompt" &&
        one.account === account &&
        one.prompt?.some((block) => block.text === text),
    ),
  );
  const log = await events(d);
  const first = log.find(
    (one) =>
      one.phase === "prompt" &&
      one.account === account &&
      one.prompt?.some((block) => block.text === text),
  ) as Event;
  const process = log.filter((one) => one.pid === first.pid);
  expect(process.map((one) => one.phase)).toEqual(["initialize", "resume", "prompt"]);
  expect(process[1].session).toBe(kept);
  expect(process[1].cwd).toBe(d.worktree);
  expect(process[1].initial).toEqual(
    chosen ? [{ configId: "account-model", type: "id", value: "chosen" }] : [],
  );
  expect(first.session).toBe(kept);
  expect(first.values).toEqual(chosen ? { "account-model": "chosen" } : {});
  b.evidence.resume = { account, runtime: new URL(b.page.url()).hash, native: process };
}
async function clean(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  b.evidence.profileEvents = await events(d);
  expect((await events(d)).filter((one) => one.phase === "unexpected")).toHaveLength(0);
  expect(b.errors).toHaveLength(0);
  await d[Symbol.asyncDispose]();
  expect(d.evidence.terminalsAfterCleanup).toBe("");
  expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
  expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
}
export default [
  scenario("profile-context-selected-kept-options-and-resume", {
    tags: ["profile-context", "startup-options", "browser", "daemon"],
    timeout: 120000,
  })
    .resource("daemon", () => open("selected"), { timeout: 90000 })
    .step(
      "Bind a native kept selection and its startup options to the selected account snapshot",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await draft(d, "account-A");
        await b.page
          .locator(".content-pane")
          .getByLabel("Model account-A", { exact: true })
          .selectOption("chosen");
        expect(
          (await events(d)).filter((one) => one.phase === "resume" || one.phase === "prompt"),
        ).toHaveLength(0);
        await submit(d, "account-A", "RESUME_SELECTED_ACCOUNT 日本語", true);
        expect((await events(d)).filter((one) => one.account === "account-B")).toHaveLength(0);
        await clean(d);
      },
    )
    .build(),
  scenario("profile-context-stale-kept-refused-before-changed-account-probe", {
    tags: ["profile-context", "startup-options", "browser", "daemon"],
    timeout: 120000,
  })
    .resource("daemon", () => open("stale"), { timeout: 90000 })
    .step(
      "Refuse a retained choice after editing the same profile, preserve the draft, then list and select the new snapshot",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        await draft(d, "account-A");
        const text = "PRESERVE_STALE_DRAFT 日本語";
        await b.page.locator(draftInput).fill(text);
        const before = await events(d);
        const accountA = join(d.folder, "account-A"),
          accountB = join(d.folder, "account-B");
        const settings = await readFile(d.settings, "utf8");
        expect(settings).toContain(accountA);
        await writeFile(d.settings, settings.replaceAll(accountA, accountB));
        await b.page.locator(start).click();
        const refusal = b.page.locator(".content-pane").getByRole("alert");
        await refusal
          .filter({ hasText: "the profile changed; select its kept conversation again" })
          .waitFor({ state: "visible", timeout: 15000 });
        expect(new URL(b.page.url()).hash.startsWith("#/new")).toBe(true);
        expect(await b.page.locator(draftInput).inputValue()).toBe(text);
        const refusedEvents = await events(d);
        expect(
          refusedEvents.filter(
            (one) =>
              one.account === "account-B" || one.phase === "resume" || one.phase === "prompt",
          ),
        ).toHaveLength(0);
        expect(
          (await readdir(join(d.state, "sessions"))).filter((name) => name.endsWith(".json")),
        ).toHaveLength(0);
        b.evidence.staleRefusal = {
          before,
          after: refusedEvents,
          draft: text,
          message: await refusal.textContent(),
          wrongAccountInvoked: false,
        };
        await b.page.reload();
        await draft(d, "account-B");
        await submit(d, "account-B", "RESUME_REFRESHED_ACCOUNT 日本語", false);
        expect(
          (await events(d)).filter((one) => one.phase === "resume" && one.account === "account-A"),
        ).toHaveLength(0);
        await clean(d);
      },
    )
    .build(),
];
