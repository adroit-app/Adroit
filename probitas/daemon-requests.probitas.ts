import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";
import { FilterMcp } from "./mcp-filter-client.ts";

const fixture = fileURLToPath(new URL("./peer-queue-agent.pl", import.meta.url));
const receiverDirectory = (d: DaemonCase) => join(d.folder, "receiver");
const firstBody = "QUEUED_REQUEST 日本語: revoke before native handover.";
const workBody = "ALLOWED_REQUEST 日本語: deliver as work without new user permissions.";
const disabledBody = "DISABLED_REQUEST 日本語: retain as information.";
type Session = { id: string; code: string; cwd: string };
type SessionRecord = { pid: number; mcp_secret: string };
type Asked = { sent: string; taken_up: boolean; note?: string };
type Native = {
  phase: string;
  cwd: string;
  turn?: number;
  prompt?: { type: string; text?: string }[];
};
async function receivesRequests(path: string): Promise<boolean> {
  const { stdout } = await promisify(execFile)("python3", [
    "-c",
    "import json,sys,tomllib; print(json.dumps(tomllib.load(open(sys.argv[1], 'rb')).get('delegation', {}).get('requests', True)))",
    path,
  ]);
  return JSON.parse(stdout) as boolean;
}
async function record(d: DaemonCase, id: string): Promise<SessionRecord> {
  return JSON.parse(await readFile(join(d.state, "sessions", `${id}.json`), "utf8"));
}
async function native(d: DaemonCase): Promise<Native[]> {
  return (await readFile(join(d.folder, "requests-agent.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((entry: Native) => entry.cwd === receiverDirectory(d));
}
async function select(d: DaemonCase, session: Session, tab: "Requests" | "Correspondence") {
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
  await b.page
    .locator(".details > .details-own")
    .getByRole("tab", { name: tab, exact: true })
    .click();
}
async function receipt(d: DaemonCase, id: string, body: string, handling: "information" | "work") {
  const b = d.browser as NonNullable<typeof d.browser>;
  const card = b.page.locator(`.details > .details-own .correspondence-message[data-id="${id}"]`);
  await b.page.waitForFunction(
    ({ id, handling }) => {
      const card = document.querySelector<HTMLElement>(
        `.details > .details-own .correspondence-message[data-id="${id}"]`,
      );
      return (
        card?.dataset.kind === "request" &&
        card.dataset.handling === handling &&
        card.dataset.state === "accepted"
      );
    },
    { id, handling },
    { timeout: 20000 },
  );
  await card.waitFor({ state: "visible", timeout: 5000 });
  expect(await card.locator(".correspondence-body").textContent()).toBe(body);
  expect(await card.textContent())
    .toContain(handling === "work" ? "Work request" : "Information only")
    .toContain("Accepted");
}
async function delivered(
  d: DaemonCase,
  body: string,
  handling: "Information only" | "Work request",
  sender: Session,
) {
  await d.until(async () =>
    (await native(d)).some(
      (entry) => entry.phase === "received" && entry.prompt?.[1]?.text === body,
    ),
  );
  const entry = (await native(d)).find(
    (one) => one.phase === "received" && one.prompt?.[1]?.text === body,
  ) as Native;
  expect(entry.prompt).toHaveLength(2);
  expect(entry.prompt?.[1]).toEqual({ type: "text", text: body });
  expect(entry.prompt?.[0]?.text ?? "")
    .toContain(handling)
    .toContain(sender.id)
    .toContain(sender.code)
    .toContain("no user permissions");
  return entry;
}
async function saved(d: DaemonCase, label: string, checked: boolean) {
  const details = (d.browser as NonNullable<typeof d.browser>).page.locator(
    ".details > .details-own",
  );
  const input = details.getByRole("checkbox", { name: label, exact: true });
  await d.until(async () => !(await input.isDisabled()) && (await input.isChecked()) === checked);
  await details.getByRole("status").filter({ hasText: "Saved." }).waitFor();
}
async function finish(d: DaemonCase, turn: number) {
  await writeFile(
    join(d.folder, `allow-turn-${turn}`),
    "Release the observed native request turn.\n",
  );
  await d.until(async () =>
    (await native(d)).some((entry) => entry.phase === "finished" && entry.turn === turn),
  );
}
export default scenario("requests-recheck-work-grants-at-native-handover", {
  tags: ["requests", "correspondence", "mcp", "browser", "daemon"],
  timeout: 180000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-requests", {
        agent: {
          name: "requests-test",
          acpSdk: "5.6.1",
          command: (folder) => ["perl", fixture, join(folder, "requests-agent.jsonl"), folder],
        },
        picker: () => ({ roots: [], ghq: false }),
        prepare: async (d) => {
          await mkdir(receiverDirectory(d));
        },
      }),
    { timeout: 90000 },
  )
  .step(
    "Revoke a queued opener request, grant later work, and retain policy and receipts through server restart",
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
      await sender.data("rename_session", { name: "Request sender 日本語" });
      const receiverId = (
        await sender.data<{ id: string }>("start_session", {
          cwd: receiverDirectory(d),
          agent: "requests-test",
          prompt: "HOLD_ROOT",
        })
      ).id;
      await d.until(async () =>
        (await native(d)).some((entry) => entry.phase === "received" && entry.turn === 1),
      );
      const receiverRecord = await record(d, receiverId);
      const receiver = new FilterMcp(d, receiverRecord.mcp_secret);
      await receiver.data("rename_session", { name: "Request receiver 日本語" });
      const sessions = await sender.data<Session[]>("sessions");
      const from = sessions.find((one) => one.id === senderId) as Session;
      const to = sessions.find((one) => one.id === receiverId) as Session;
      await select(d, to, "Requests");
      const details = b.page.locator(".details > .details-own");
      const grant = details.getByRole("checkbox", {
        name: `Receive work requests from ${from.code}`,
        exact: true,
      });
      await grant.waitFor();
      expect(await grant.isChecked()).toBe(true);
      expect(
        await details
          .getByRole("checkbox", { name: "Start sessions through MCP", exact: true })
          .isChecked(),
      ).toBe(true);
      expect(
        await details
          .getByRole("checkbox", { name: "Receive work requests", exact: true })
          .isChecked(),
      ).toBe(true);
      expect(await details.textContent())
        .toContain("Request sender 日本語")
        .toContain(from.code)
        .toContain(from.cwd);
      const queued = await sender.data<Asked>("request", {
        to: receiverId,
        body: firstBody,
        from: "spoofed-sender",
      });
      expect(queued.taken_up).toBe(true);
      expect(queued.sent.length).toBeGreaterThan(0);
      await select(d, to, "Correspondence");
      const waiting = b.page.locator(
        `.details > .details-own .correspondence-message[data-id="${queued.sent}"]`,
      );
      await waiting.waitFor();
      expect(await waiting.getAttribute("data-kind")).toBe("request");
      expect(await waiting.getAttribute("data-state")).toBe("pending");
      expect(await waiting.textContent()).toContain("Awaiting handover");
      expect((await native(d)).filter((entry) => entry.phase === "received")).toHaveLength(1);
      await d.capture("daemon-requests-pending");
      await select(d, to, "Requests");
      await grant.uncheck();
      await saved(d, `Receive work requests from ${from.code}`, false);
      expect(await grant.isChecked()).toBe(false);
      await writeFile(
        join(d.folder, "allow-turn-1"),
        "Release only after the user revoked the opener grant.\n",
      );
      const information = await delivered(d, firstBody, "Information only", from);
      await select(d, to, "Correspondence");
      await receipt(d, queued.sent, firstBody, "information");
      await d.capture("daemon-requests-revoked-information");
      await finish(d, 2);
      await select(d, to, "Requests");
      await grant.check();
      await saved(d, `Receive work requests from ${from.code}`, true);
      expect(await grant.isChecked()).toBe(true);
      const work = await sender.data<Asked>("request", { to: receiverId, body: workBody });
      expect(work.taken_up).toBe(true);
      const workNative = await delivered(d, workBody, "Work request", from);
      await select(d, to, "Correspondence");
      await receipt(d, work.sent, workBody, "work");
      await d.capture("daemon-requests-allowed-work");
      await finish(d, 3);
      await select(d, to, "Requests");
      await grant.uncheck();
      await saved(d, `Receive work requests from ${from.code}`, false);
      const server = d.children[0];
      const args = server.spawnargs.slice(1);
      const settingsA = d.settings;
      const settingsB = join(d.folder, "restarted-settings.toml");
      const originalSettings = await readFile(settingsA, "utf8");
      expect(await receivesRequests(settingsA)).toBe(true);
      await writeFile(settingsB, originalSettings);
      const settingsFlag = args.indexOf("--settings");
      expect(settingsFlag).toBeGreaterThan(-1);
      expect(args[settingsFlag + 1]).toBe(settingsA);
      args[settingsFlag + 1] = settingsB;
      const url = b.page.url();
      await b.page.goto("about:blank");
      server.kill("SIGTERM");
      await d.until(async () => server.exitCode !== null || server.signalCode !== null);
      expect(await d.processExists(receiverRecord.pid)).toBe(true);
      const restarted = d.start(args);
      await d.until(async () =>
        fetch(new URL(url).origin).then(
          (response) => response.ok,
          () => false,
        ),
      );
      expect(restarted.pid).not.toBe(server.pid);
      expect((await record(d, receiverId)).pid).toBe(receiverRecord.pid);
      await b.page.goto(url);
      await select(d, to, "Requests");
      await grant.waitFor();
      expect(await grant.isChecked()).toBe(false);
      await d.capture("daemon-requests-policy-after-restart");
      const reset = details.getByRole("button", {
        name: `Use default for ${from.code}`,
        exact: true,
      });
      expect(await reset.isDisabled()).toBe(false);
      await reset.click();
      await saved(d, `Receive work requests from ${from.code}`, true);
      expect(await reset.isDisabled()).toBe(true);
      await details.getByRole("checkbox", { name: "Receive work requests", exact: true }).uncheck();
      await saved(d, "Receive work requests", false);
      expect(await readFile(settingsA, "utf8")).toBe(originalSettings);
      expect(await receivesRequests(settingsA)).toBe(true);
      expect(await receivesRequests(settingsB)).toBe(false);
      b.evidence.settingsSources = {
        previous: { path: settingsA, requests: true },
        current: { path: settingsB, requests: false },
      };
      const disabled = await sender.data<Asked>("request", { to: receiverId, body: disabledBody });
      expect(disabled.taken_up).toBe(false);
      const disabledNative = await delivered(d, disabledBody, "Information only", from);
      await select(d, to, "Correspondence");
      await receipt(d, disabled.sent, disabledBody, "information");
      await finish(d, 4);
      b.evidence.requests = { queued, work, disabled };
      b.evidence.native = { information, work: workNative, disabled: disabledNative };
      b.evidence.restart = {
        oldServer: server.pid,
        newServer: restarted.pid,
        receiverHost: receiverRecord.pid,
        survived: await d.processExists(receiverRecord.pid),
        code: to.code,
      };
      b.evidence.senderMcp = sender.exchanges;
      b.evidence.receiverMcp = receiver.exchanges;
      sender.assertNoCredentialInEvidence(b.evidence);
      receiver.assertNoCredentialInEvidence(b.evidence);
      await d.capture("daemon-requests-global-information");
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
