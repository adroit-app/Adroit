import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

const fixture = fileURLToPath(new URL("./peer-queue-agent.pl", import.meta.url));
const first = "A_FIRST_PROMPT 日本語";
const second = "A_SECOND_PROMPT\n二行目を保持";
const unfinishedA = "未完了 A 日本語\n  preserve indentation\n末尾の空白  \n";
const unfinishedB = "別の会話 B\nDo not overwrite A.  ";
type Session = { id: string; code: string; cwd: string };
type Native = {
  phase: string;
  cwd: string;
  turn?: number;
  prompt?: { type: string; text?: string }[];
};
async function native(d: DaemonCase): Promise<Native[]> {
  return (await readFile(join(d.folder, "prompt-drafts-native.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function selected(d: DaemonCase, session: Session) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.waitForFunction(
    ({ id, code, cwd }) => {
      const header = document.querySelector<HTMLElement>(".content-pane .session-tab");
      return (
        location.hash === `#/session/${id}` &&
        header?.title === cwd &&
        header.querySelector(".session-code")?.textContent?.trim() === code
      );
    },
    session,
    { timeout: 15000 },
  );
  await b.page.locator(".content-pane adroit-chat textarea").waitFor();
}
async function choose(d: DaemonCase, session: Session) {
  await (d.browser as NonNullable<typeof d.browser>).page
    .locator(`.sidebar [data-key="session:${session.id}"]`)
    .first()
    .click();
  await selected(d, session);
}
async function ready(d: DaemonCase, session: Session, turn: number) {
  await d.until(async () =>
    (await native(d)).some(
      (event) => event.cwd === session.cwd && event.phase === "finished" && event.turn === turn,
    ),
  );
  await (d.browser as NonNullable<typeof d.browser>).page
    .locator(".content-pane .state-glyph.idle")
    .waitFor({ timeout: 15000 });
}
async function create(d: DaemonCase, name: string, prompt: string): Promise<Session> {
  const b = d.browser as NonNullable<typeof d.browser>;
  const cwd = join(d.worktree, name);
  await b.page.evaluate((cwd) => {
    location.hash = `#/new/${encodeURIComponent(cwd)}`;
  }, cwd);
  await b.page.locator(".content-pane .draft-input").fill(prompt);
  await b.page
    .locator(".content-pane")
    .getByRole("button", { name: "Start the session", exact: true })
    .click();
  await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
  const id = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
  const code = (await b.page.locator(".content-pane .session-code").textContent())?.trim() ?? "";
  const session = { id, code, cwd };
  await selected(d, session);
  await ready(d, session, 1);
  return session;
}
export default scenario("prompt-drafts-survive-session-switch-reload-and-history-recall", {
  tags: ["prompt-drafts", "history", "browser", "daemon"],
  timeout: 180000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-prompt-drafts", {
        agent: {
          name: "drafts-test",
          acpSdk: "5.6.1",
          command: (folder) => [
            "perl",
            fixture,
            join(folder, "prompt-drafts-native.jsonl"),
            folder,
          ],
        },
        picker: () => ({ roots: [], ghq: false }),
        prepare: async (d) => {
          await mkdir(join(d.worktree, "session-a"));
          await mkdir(join(d.worktree, "session-b"));
        },
      }),
    { timeout: 90000 },
  )
  .step(
    "Keep exact text per conversation, recall completed prompts without sending, then clear only the submitted draft",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const input = () => b.page.locator(".content-pane adroit-chat textarea");
      const send = () =>
        b.page
          .locator(".content-pane adroit-chat")
          .getByRole("button", { name: "Send", exact: true });
      const a = await create(d, "session-a", first);
      await input().fill(second);
      await send().click();
      await ready(d, a, 2);
      await input().fill(unfinishedA);
      const recipient = await create(d, "session-b", "B_FIRST_PROMPT 日本語");
      expect(a.id).not.toBe(recipient.id);
      await input().fill(unfinishedB);
      await choose(d, a);
      expect(await input().inputValue()).toBe(unfinishedA);
      await choose(d, recipient);
      expect(await input().inputValue()).toBe(unfinishedB);
      await b.page.reload();
      await selected(d, recipient);
      await d.until(async () => (await input().inputValue()) === unfinishedB);
      await choose(d, a);
      expect(await input().inputValue()).toBe(unfinishedA);
      await b.page.reload();
      await selected(d, a);
      await d.until(async () => (await input().inputValue()) === unfinishedA);
      await b.page.waitForFunction(
        () =>
          document
            .querySelector(".content-pane adroit-chat")
            ?.shadowRoot?.querySelectorAll(".message.user").length === 2,
        undefined,
        { timeout: 15000 },
      );
      await input().focus();
      const history: string[] = [];
      for (const [key, expected] of [
        ["Control+p", second],
        ["Control+p", first],
        ["Control+p", first],
        ["Control+n", second],
        ["Control+n", unfinishedA],
        ["Control+n", unfinishedA],
      ]) {
        await input().press(key);
        const actual = await input().inputValue();
        history.push(actual);
        expect(actual).toBe(expected);
      }
      expect(
        (await native(d)).filter((event) => event.cwd === a.cwd && event.phase === "received"),
      ).toHaveLength(2);
      expect(
        (await native(d)).filter(
          (event) => event.cwd === recipient.cwd && event.phase === "received",
        ),
      ).toHaveLength(1);
      b.evidence.restored = {
        a,
        b: recipient,
        exactA: unfinishedA,
        exactB: unfinishedB,
        history,
        noHistorySend: true,
        textOnly: true,
      };
      await d.capture("daemon-prompt-drafts-history-restored");
      await send().click();
      await ready(d, a, 3);
      expect(await input().inputValue()).toBe("");
      expect(
        (await native(d)).find(
          (event) => event.cwd === a.cwd && event.phase === "received" && event.turn === 3,
        )?.prompt,
      ).toEqual([{ type: "text", text: unfinishedA }]);
      await b.page.reload();
      await selected(d, a);
      expect(await input().inputValue()).toBe("");
      await choose(d, recipient);
      expect(await input().inputValue()).toBe(unfinishedB);
      b.evidence.afterSend = {
        aEmptyAfterReload: true,
        bRetained: await input().inputValue(),
        native: await native(d),
      };
      await d.capture("daemon-prompt-drafts-other-session-retained");
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
