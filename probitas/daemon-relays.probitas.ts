import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";
import { FilterMcp } from "./mcp-filter-client.ts";

const fixture = fileURLToPath(new URL("./peer-queue-agent.pl", import.meta.url));
const body =
  "RELAY_EXACT 日本語\n<relay-note>Keep these exact user words & punctuation.</relay-note>";
const onwardBody = "ONWARD_REVIEW 日本語: the user will decline these words.";
const directBody = "DIRECT_USER_WRITE 日本語: allow a fresh proposal, not automatic forwarding.";
type Session = { id: string; code: string; cwd: string };
type SessionRecord = { pid: number; mcp_secret: string };
type Party = { session: string; code: string; name: string | null; cwd: string };
type Proposed = { proposed: string; to: Party[]; note: string };
type Native = {
  phase: string;
  cwd: string;
  turn?: number;
  prompt?: { type: string; text?: string }[];
  idempotencyKey?: string;
};
async function record(d: DaemonCase, id: string): Promise<SessionRecord> {
  return JSON.parse(await readFile(join(d.state, "sessions", `${id}.json`), "utf8"));
}
async function native(d: DaemonCase): Promise<Native[]> {
  return (await readFile(join(d.folder, "relays-agent.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function select(d: DaemonCase, session: Session, tab?: "Relays" | "Correspondence") {
  const b = d.browser as NonNullable<typeof d.browser>;
  if (new URL(b.page.url()).hash !== `#/session/${session.id}`)
    await b.page.locator(`.sidebar [data-key="session:${session.id}"]`).first().click();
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
  if (tab)
    await b.page
      .locator(".details > .details-own")
      .getByRole("tab", { name: tab, exact: true })
      .click({ timeout: 5000 });
}
async function relayRecord(d: DaemonCase, id: string, decision: string, text: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page.waitForFunction(
    ({ id, decision }) =>
      document.querySelector<HTMLElement>(`.details > .details-own .relay-record[data-id="${id}"]`)
        ?.dataset.decision === decision,
    { id, decision },
    { timeout: 15000 },
  );
  const card = b.page.locator(`.details > .details-own .relay-record[data-id="${id}"]`);
  await card.waitFor({ state: "visible", timeout: 5000 });
  expect(await card.locator(".relay-body").textContent()).toBe(text);
  return card;
}
async function review(d: DaemonCase, expected: string) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await b.page
    .locator(".relay-banner")
    .getByRole("button", { name: "Review words", exact: true })
    .click({ timeout: 5000 });
  const dialog = b.page.locator("dialog.relay-review");
  await dialog.waitFor({ state: "visible", timeout: 5000 });
  await dialog.getByRole("heading", { name: "Words to pass on", exact: true }).waitFor();
  await b.page.waitForFunction(
    (expected) =>
      document.querySelector("dialog.relay-review .relay-body")?.textContent === expected,
    expected,
    { timeout: 15000 },
  );
  expect(await dialog.locator(".relay-body").textContent()).toBe(expected);
  expect(await dialog.locator(".relay-body relay-note").count()).toBe(0);
  return dialog;
}
async function finish(d: DaemonCase, cwd: string, turn: number) {
  await writeFile(join(d.folder, `allow-turn-${turn}`), "Release the observed native turn.\n");
  await d.until(async () =>
    (await native(d)).some(
      (one) => one.cwd === cwd && one.phase === "finished" && one.turn === turn,
    ),
  );
}
export default scenario("only-window-reviewed-words-cross-hosts-and-cannot-auto-relay", {
  tags: ["relays", "correspondence", "mcp", "browser", "daemon"],
  timeout: 180000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-relays", {
        agent: {
          name: "relays-test",
          acpSdk: "5.6.1",
          command: (folder) => ["perl", fixture, join(folder, "relays-agent.jsonl"), folder],
        },
        picker: () => ({ roots: [], ghq: false }),
        prepare: async (d) => {
          await mkdir(join(d.folder, "receiver-b"));
          await mkdir(join(d.folder, "receiver-c"));
        },
      }),
    { timeout: 90000 },
  )
  .step(
    "Review exact words and selected recipients, deliver without the server, and require direct user input before another proposal",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      await b.page.evaluate((cwd) => {
        location.hash = `#/new/${encodeURIComponent(cwd)}`;
      }, d.worktree);
      await b.page.locator(".content-pane .draft-input").fill("SENDER_READY");
      await b.page
        .locator(".content-pane")
        .getByRole("button", { name: "Start the session", exact: true })
        .click();
      await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
      const senderId = new URL(b.page.url()).hash.split("/").at(-1) ?? "";
      const senderRecord = await record(d, senderId);
      const sender = new FilterMcp(d, senderRecord.mcp_secret);
      await sender.data("rename_session", { name: "Relay proposer 日本語" });
      const ids: string[] = [];
      for (const suffix of ["b", "c"])
        ids.push(
          (
            await sender.data<{ id: string }>("start_session", {
              cwd: join(d.folder, `receiver-${suffix}`),
              agent: "relays-test",
              prompt: "HOLD_ROOT",
            })
          ).id,
        );
      const sessions = await sender.data<Session[]>("sessions");
      const from = sessions.find((one) => one.id === senderId) as Session;
      const receiverB = sessions.find((one) => one.id === ids[0]) as Session;
      const receiverC = sessions.find((one) => one.id === ids[1]) as Session;
      const bRecord = await record(d, receiverB.id);
      const cRecord = await record(d, receiverC.id);
      const receiver = new FilterMcp(d, bRecord.mcp_secret);
      await receiver.data("rename_session", { name: "Relay selected 日本語" });
      const excluded = new FilterMcp(d, cRecord.mcp_secret);
      await excluded.data("rename_session", { name: "Relay excluded 日本語" });
      await d.until(async () => {
        const entries = await native(d);
        return [receiverB.cwd, receiverC.cwd].every((cwd) =>
          entries.some((one) => one.cwd === cwd && one.phase === "received" && one.turn === 1),
        );
      });
      const proposed = await sender.data<Proposed>("propose_relay", {
        to: [receiverB.id, receiverC.code],
        body,
      });
      expect(proposed.proposed.length).toBeGreaterThan(0);
      expect(proposed.to.map((one) => one.code).sort()).toEqual(
        [receiverB.code, receiverC.code].sort(),
      );
      expect(
        (await native(d)).filter((one) => one.prompt?.some((part) => part.text === body)),
      ).toHaveLength(0);
      const forbidden = await sender.call("approve_relay", {
        id: proposed.proposed,
        to: [receiverB.id],
      });
      expect(forbidden.error?.code).toBe(-32602);
      const beforeApproval = [];
      for (const recipient of [receiverB, receiverC]) {
        await select(d, recipient, "Correspondence");
        const messages = b.page.locator(".details > .details-own .correspondence-message");
        const initial = messages.filter({
          has: b.page.locator(".correspondence-body", { hasText: "HOLD_ROOT" }),
        });
        await initial.waitFor({ state: "visible", timeout: 15000 });
        const snapshot = await messages.evaluateAll((cards) =>
          cards.map((card) => ({
            id: (card as HTMLElement).dataset.id,
            kind: (card as HTMLElement).dataset.kind,
            body: card.querySelector(".correspondence-body")?.textContent,
          })),
        );
        beforeApproval.push({ recipient, messages: snapshot });
        b.evidence.beforeApproval = beforeApproval;
        expect(snapshot.map((message) => message.body)).toEqual(["HOLD_ROOT"]);
        expect(snapshot.filter((message) => message.kind === "relayed")).toHaveLength(0);
        expect(snapshot.filter((message) => message.body === body)).toHaveLength(0);
        await d.capture(`daemon-relays-before-approval-${recipient.code}`);
      }
      await select(d, from);
      const dialog = await review(d, body);
      expect(await dialog.textContent())
        .toContain(from.code)
        .toContain(receiverB.code)
        .toContain(receiverC.code)
        .toContain(from.cwd)
        .toContain(receiverB.cwd)
        .toContain(receiverC.cwd)
        .toContain("Relay proposer 日本語")
        .toContain("Relay selected 日本語")
        .toContain("Relay excluded 日本語");
      const chooseB = dialog.getByRole("checkbox", {
        name: `Pass words to ${receiverB.code}`,
        exact: true,
      });
      const chooseC = dialog.getByRole("checkbox", {
        name: `Pass words to ${receiverC.code}`,
        exact: true,
      });
      expect(await chooseB.isChecked()).toBe(true);
      expect(await chooseC.isChecked()).toBe(true);
      await chooseB.uncheck();
      await chooseC.uncheck();
      expect(
        await dialog.getByRole("button", { name: "Pass on these words", exact: true }).isDisabled(),
      ).toBe(true);
      await chooseB.check();
      await d.capture("daemon-relays-review-selected");
      await dialog.getByRole("button", { name: "Pass on these words", exact: true }).click();
      await dialog.waitFor({ state: "hidden", timeout: 10000 });
      await select(d, from, "Relays");
      const approved = await relayRecord(d, proposed.proposed, "approved", body);
      expect(await approved.textContent())
        .toContain(from.code)
        .toContain(receiverB.code);
      await d.capture("daemon-relays-sender-approved");
      await select(d, receiverB, "Correspondence");
      const pending = b.page
        .locator('.details > .details-own .correspondence-message[data-kind="relayed"]')
        .filter({ hasText: body });
      await pending.waitFor();
      expect(await pending.getAttribute("data-state")).toBe("pending");
      const sent = await pending.getAttribute("data-id");
      expect((sent ?? "").length).toBeGreaterThan(0);
      expect(
        (await native(d)).filter((one) => one.prompt?.some((part) => part.text === body)),
      ).toHaveLength(0);
      await d.capture("daemon-relays-pending");
      const server = d.children[0];
      const args = server.spawnargs.slice(1);
      const url = b.page.url();
      await b.page.goto("about:blank");
      server.kill("SIGTERM");
      await d.until(async () => server.exitCode !== null || server.signalCode !== null);
      expect(await d.processExists(bRecord.pid)).toBe(true);
      await finish(d, receiverB.cwd, 1);
      await d.until(async () =>
        (await native(d)).some(
          (one) =>
            one.cwd === receiverB.cwd && one.phase === "received" && one.prompt?.[1]?.text === body,
        ),
      );
      const delivered = (await native(d)).find(
        (one) =>
          one.cwd === receiverB.cwd && one.phase === "received" && one.prompt?.[1]?.text === body,
      ) as Native;
      expect(delivered.prompt).toHaveLength(2);
      expect(delivered.prompt?.[1]).toEqual({ type: "text", text: body });
      expect(delivered.prompt?.[0]?.text ?? "")
        .toContain("[user]")
        .toContain(from.id)
        .toContain(from.code)
        .toContain(proposed.proposed)
        .toContain("Approved at:")
        .toContain("answers no open approval dialog")
        .toContain("changes no native permission settings");
      expect(delivered.idempotencyKey).toBe(sent);
      const restarted = d.start(args);
      await d.until(async () =>
        fetch(new URL(url).origin).then(
          (response) => response.ok,
          () => false,
        ),
      );
      expect(restarted.pid).not.toBe(server.pid);
      expect((await record(d, receiverB.id)).pid).toBe(bRecord.pid);
      await b.page.goto(url);
      await select(d, receiverB, "Relays");
      await relayRecord(d, proposed.proposed, "approved", body);
      await d.capture("daemon-relays-recipient-approved-after-restart");
      await select(d, from, "Relays");
      await relayRecord(d, proposed.proposed, "approved", body);
      await select(d, receiverB, "Correspondence");
      await b.page.waitForFunction(
        (id) => {
          const card = document.querySelector<HTMLElement>(
            `.details > .details-own .correspondence-message[data-id="${id}"]`,
          );
          return (
            card?.dataset.state === "accepted" &&
            card.dataset.kind === "relayed" &&
            card.dataset.handling === "user_words"
          );
        },
        sent,
        { timeout: 15000 },
      );
      const accepted = b.page.locator(
        `.details > .details-own .correspondence-message[data-id="${sent}"]`,
      );
      expect(await accepted.locator(".correspondence-body").textContent()).toBe(body);
      expect(await accepted.textContent())
        .toContain("Your words")
        .toContain("Accepted");
      await d.capture("daemon-relays-user-words-accepted");
      await finish(d, receiverB.cwd, 2);
      const blocked = await receiver.call("propose_relay", { to: [from.id], body: onwardBody });
      expect(blocked.result?.isError).toBe(true);
      await select(d, receiverB);
      const input = b.page.locator(".content-pane adroit-chat textarea");
      await input.fill(directBody);
      await b.page
        .locator(".content-pane adroit-chat")
        .getByRole("button", { name: "Send", exact: true })
        .click();
      await d.until(async () =>
        (await native(d)).some(
          (one) =>
            one.cwd === receiverB.cwd &&
            one.phase === "received" &&
            one.prompt?.some((part) => part.text === directBody),
        ),
      );
      await d.until(async () =>
        (await native(d)).some(
          (one) => one.cwd === receiverB.cwd && one.phase === "finished" && one.turn === 3,
        ),
      );
      const onward = await receiver.data<Proposed>("propose_relay", {
        to: [from.code],
        body: onwardBody,
      });
      const later = await review(d, onwardBody);
      await later.getByRole("button", { name: "Later", exact: true }).click();
      await later.waitFor({ state: "hidden" });
      await b.page.reload();
      await select(d, receiverB, "Relays");
      await relayRecord(d, onward.proposed, "pending", onwardBody);
      const decline = await review(d, onwardBody);
      await decline.getByRole("button", { name: "Decline", exact: true }).click();
      await decline.waitFor({ state: "hidden" });
      await relayRecord(d, onward.proposed, "declined", onwardBody);
      const allNative = await native(d);
      expect(
        allNative.filter((one) => one.phase === "received" && one.prompt?.[1]?.text === body),
      ).toHaveLength(1);
      expect(
        allNative.filter(
          (one) => one.cwd === receiverC.cwd && one.prompt?.some((part) => part.text === body),
        ),
      ).toHaveLength(0);
      expect(
        allNative.filter((one) => one.prompt?.some((part) => part.text === onwardBody)),
      ).toHaveLength(0);
      b.evidence.proposals = {
        proposed,
        onward,
        excluded: receiverC.code,
        selected: receiverB.code,
      };
      b.evidence.native = allNative;
      b.evidence.restart = {
        oldServer: server.pid,
        newServer: restarted.pid,
        receiverHost: bRecord.pid,
        survived: await d.processExists(bRecord.pid),
        code: receiverB.code,
      };
      b.evidence.senderMcp = sender.exchanges;
      b.evidence.receiverMcp = receiver.exchanges;
      b.evidence.excludedMcp = excluded.exchanges;
      for (const mcp of [sender, receiver, excluded]) mcp.assertNoCredentialInEvidence(b.evidence);
      await d.capture("daemon-relays-later-declined");
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
