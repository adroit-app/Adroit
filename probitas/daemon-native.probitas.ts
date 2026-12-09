import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const fixture = fileURLToPath(new URL("./native-agent.pl", import.meta.url));
const native = ".native-conversation";
const open = (name: string) =>
  DaemonCase.open(name, {
    agent: {
      name: "native-test",
      acpSdk: "5.6.1",
      command: (folder) => ["perl", fixture, "acp", folder],
    },
  });
async function events(d: DaemonCase) {
  return (await readFile(join(d.folder, "native-events.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { phase: string; pid: number });
}
async function start(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.evaluate(
    (hash) => {
      location.hash = hash;
    },
    `#/new/${encodeURIComponent(d.worktree)}`,
  );
  await b.page
    .locator(".content-pane .console-empty-path")
    .filter({ hasText: d.worktree })
    .waitFor();
  await b.page
    .locator('.content-pane select[aria-label="Agent setup"]:visible')
    .selectOption("native-test");
  await b.page.getByRole("button", { name: "Start the session", exact: true }).click();
  await b.page.locator("adroit-chat textarea").waitFor();
  await b.page.getByRole("button", { name: "Native TUI", exact: true }).waitFor();
  return (await b.page.locator(".content-pane .session-code").textContent()) ?? "";
}
async function enter(d: DaemonCase) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.getByRole("button", { name: "Native TUI", exact: true }).click();
  await b.page.locator(`${native} .term-view[data-state="connected"]`).waitFor();
  await b.page
    .locator(`${native} [data-row]`)
    .filter({ hasText: /^NATIVE_READY pid=/ })
    .waitFor();
  const latest = (await events(d)).filter((event) => event.phase === "native-started").at(-1);
  expect(latest?.pid ?? 0).toBeGreaterThan(0);
  return latest?.pid as number;
}
const test = (name: string) =>
  scenario(`native-tui-${name}`, {
    tags: ["session", "native", "browser", "daemon"],
    timeout: 120000,
  }).resource("daemon", () => open(`daemon-native-${name}`), { timeout: 90000 });

export default [
  test("retained-composer")
    .step(
      "Continue an idle conversation in its native TUI while retaining the actual chat composer",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        const code = await start(d),
          draft = `Unsent native 日本語 ${crypto.randomUUID()}`;
        expect(code).not.toBe("");
        const other = await b.page.context().newPage();
        const otherErrors: string[] = [];
        other.on("pageerror", (error) => otherErrors.push(error.message));
        try {
          await other.goto(b.page.url());
          await other.locator(".content-pane adroit-chat textarea").waitFor();
          await other.getByRole("button", { name: "Native TUI", exact: true }).waitFor();
          await b.page.locator(".content-pane .session-tab").dblclick();
          const editor = b.page
            .locator(".content-pane")
            .getByLabel("Session name", { exact: true });
          const unsaved = "Unsent rename 日本語";
          const changed = "External watch rename";
          await editor.fill(unsaved);
          await other.locator(".content-pane .session-tab").dblclick();
          const otherEditor = other
            .locator(".content-pane")
            .getByLabel("Session name", { exact: true });
          await otherEditor.fill(changed);
          await otherEditor.press("Enter");
          await b.page.waitForFunction(
            (title) =>
              document.querySelector(".content-pane .session-tab")?.textContent?.includes(title),
            changed,
          );
          const retained = await editor.evaluate((node) => ({
            focused: document.activeElement === node,
            hidden: (node as HTMLInputElement).hidden,
            value: (node as HTMLInputElement).value,
          }));
          b.evidence.renameFocus = { changed, unsaved, retained, otherErrors };
          expect(retained.focused).toBe(true);
          expect(retained.hidden).toBe(false);
          expect(retained.value).toBe(unsaved);
          expect(otherErrors).toHaveLength(0);
          await other.close();
          await editor.press("Escape");
        } finally {
          if (!other.isClosed()) await other.close();
        }
        await b.page.locator("adroit-chat textarea").fill(draft);
        await b.page.locator('adroit-chat input[type="file"]').setInputFiles({
          name: "native-pixel.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
            "base64",
          ),
        });
        await b.page.locator('adroit-chat .thumb[role="listitem"]').waitFor();
        const before = await b.page.locator("adroit-chat").evaluate((chat) => {
          (window as typeof window & { __nativeChat?: Element }).__nativeChat = chat;
          return (
            chat as typeof chat & { attachments: { id: string; name: string; data: string }[] }
          ).attachments.map(({ id, name, data }) => ({ id, name, data }));
        });
        const pid = await enter(d);
        const same = await b.page
          .locator("adroit-chat")
          .evaluate(
            (chat) => (window as typeof window & { __nativeChat?: Element }).__nativeChat === chat,
          );
        expect(same).toBe(true);
        expect(await b.page.locator("adroit-chat textarea").inputValue()).toBe(draft);
        b.evidence.handoff = {
          code,
          pid,
          draft,
          attachments: before.map(({ id, name }) => ({ id, name })),
        };
        return { code, pid, draft, before };
      },
    )
    .step(
      "Refuse return while the native writer is running, then restore history and the original unsent draft",
      async ({ resources: { daemon: d }, previous }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        const resumes = (await events(d)).filter((event) => event.phase === "acp-resumed").length;
        await b.page.getByRole("button", { name: "Return to chat", exact: true }).click();
        await b.page
          .locator(native)
          .getByText(/native (?:terminal still has running processes|conversation is busy)/)
          .waitFor();
        expect(await d.processExists(previous.pid)).toBe(true);
        expect((await events(d)).filter((event) => event.phase === "acp-resumed")).toHaveLength(
          resumes,
        );
        await writeFile(join(d.folder, "exit-native"), "exit\n");
        await b.page.getByRole("button", { name: "Native TUI", exact: true }).waitFor();
        await b.page
          .locator("adroit-chat")
          .getByText("native history retained", { exact: false })
          .waitFor();
        const after = await b.page.locator("adroit-chat").evaluate((chat) => ({
          same: (window as typeof window & { __nativeChat?: Element }).__nativeChat === chat,
          attachments: (
            chat as typeof chat & { attachments: { id: string; name: string; data: string }[] }
          ).attachments.map(({ id, name, data }) => ({ id, name, data })),
        }));
        b.evidence.returned = { ...after, events: await events(d) };
        expect(after.same).toBe(true);
        expect(after.attachments).toEqual(previous.before);
        expect(await b.page.locator("adroit-chat textarea").inputValue()).toBe(previous.draft);
        expect(await b.page.locator(".content-pane .session-code").textContent()).toBe(
          previous.code,
        );
        expect(await b.page.locator('adroit-chat .thumb[role="listitem"]').count()).toBe(1);
        expect(b.errors).toHaveLength(0);
        await d.capture("daemon-native-retained-composer-returned");
        await d[Symbol.asyncDispose]();
        expect(d.evidence.terminalsAfterCleanup).toBe("");
        expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
        expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
      },
    )
    .build(),
  test("reload-active-and-ended")
    .step(
      "Reload an active native terminal without creating a second native writer",
      async ({ resources: { daemon: d } }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        const code = await start(d),
          pid = await enter(d);
        const starts = (await events(d)).filter((event) => event.phase === "native-started").length;
        await b.page.reload();
        await b.page.locator(`${native} .term-view[data-state="connected"]`).waitFor();
        await b.page
          .locator(`${native} [data-row]`)
          .filter({ hasText: new RegExp(`^NATIVE_READY pid=${pid}`) })
          .waitFor();
        expect(await d.processExists(pid)).toBe(true);
        expect((await events(d)).filter((event) => event.phase === "native-started")).toHaveLength(
          starts,
        );
        expect(await b.page.locator(".content-pane .session-code").textContent()).toBe(code);
        b.evidence.activeReload = { pid, code, events: await events(d) };
        await d.capture("daemon-native-active-reload");
        return { pid, code };
      },
    )
    .step(
      "Open the page after native exit and resume the same conversation from its saved association",
      async ({ resources: { daemon: d }, previous }) => {
        const b = d.browser as NonNullable<typeof d.browser>;
        const url = b.page.url();
        // A blank page cannot consume the ended association through auto-return.
        await b.page.goto("about:blank");
        await writeFile(join(d.folder, "exit-native"), "exit\n");
        await d.until(async () => !(await d.processExists(previous.pid)));
        await b.page.goto(url);
        await b.page.getByRole("button", { name: "Native TUI", exact: true }).waitFor();
        await b.page
          .locator("adroit-chat")
          .getByText("native history retained", { exact: false })
          .waitFor();
        expect(await b.page.locator(".content-pane .session-code").textContent()).toBe(
          previous.code,
        );
        b.evidence.endedReload = { events: await events(d) };
        expect(b.errors).toHaveLength(0);
        await d.capture("daemon-native-ended-reload");
        await d[Symbol.asyncDispose]();
        expect(d.evidence.terminalsAfterCleanup).toBe("");
        expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
        expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
      },
    )
    .build(),
];
