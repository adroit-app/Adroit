import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";
import { createLegacyHistory, legacy } from "./imported-history-fixture.mjs";
import { FilterMcp } from "./mcp-filter-client.ts";

const fixture = fileURLToPath(new URL("./peer-queue-agent.pl", import.meta.url));
const currentBody = "CURRENT_REQUEST 日本語: historical grants must not authorize this work.";
type Session = { id: string; code: string; cwd: string };
type Native = { phase: string; cwd: string; prompt?: { type: string; text?: string }[] };
type Imported = {
  key: string | undefined;
  kind: string | undefined;
  body: string;
  text: string | null;
  controls: number;
};
async function native(d: DaemonCase): Promise<Native[]> {
  return (await readFile(join(d.folder, "imported-agent.jsonl"), "utf8").catch(() => ""))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function choose(d: DaemonCase, session: Session, tab = "Correspondence") {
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
    .click({ timeout: 5000 });
}
async function importedPages(d: DaemonCase, session: Session) {
  const b = d.browser as NonNullable<typeof d.browser>;
  await choose(d, session);
  const history = b.page.locator(".details > .details-own section.imported-history");
  await history
    .getByRole("heading", { name: "Imported history", exact: true })
    .waitFor({ timeout: 5000 });
  await history.locator(".imported-record").first().waitFor({ state: "visible", timeout: 15000 });
  expect(await history.textContent())
    .toContain("Old Adroit")
    .toContain("read-only");
  const current = b.page.locator(".details > .details-own .correspondence-message");
  const activeIds = await current.evaluateAll((cards) =>
    cards.map((card) => (card as HTMLElement).dataset.id),
  );
  const records: Imported[] = [];
  const pages: string[][] = [];
  for (let page = 0; page < 5; page++) {
    const entries = await history.locator(".imported-record").evaluateAll((cards) =>
      cards.map((card) => ({
        key: (card as HTMLElement).dataset.key,
        kind: (card as HTMLElement).dataset.kind,
        body: card.querySelector(".imported-body")?.textContent ?? "",
        text: card.textContent,
        controls: card.querySelectorAll("button,input,select,textarea").length,
      })),
    );
    records.push(...entries);
    pages.push(entries.map((entry) => entry.key ?? ""));
    expect(entries.every((entry) => entry.controls === 0)).toBe(true);
    expect(
      await current.evaluateAll((cards) => cards.map((card) => (card as HTMLElement).dataset.id)),
    ).toEqual(activeIds);
    const next = history.getByRole("button", { name: "Next imported records", exact: true });
    if (await next.isDisabled()) break;
    const before = entries[0].key;
    await next.click();
    await b.page.waitForFunction(
      (key) =>
        document.querySelector<HTMLElement>("section.imported-history .imported-record")?.dataset
          .key !== key,
      before,
      { timeout: 10000 },
    );
  }
  expect(pages.length).toBeGreaterThan(1);
  expect(new Set(records.map((entry) => entry.key)).size).toBe(records.length);
  expect(records.filter((entry) => entry.body.startsWith("LEGACY_PAGE_"))).toHaveLength(25);
  expect(records.some((entry) => entry.kind === "opener")).toBe(true);
  expect(
    records.some((entry) => entry.kind === "grant" && (entry.text ?? "").includes("allowed")),
  ).toBe(true);
  for (const text of [legacy.request, legacy.message, legacy.pendingRelay, legacy.approvedRelay])
    expect(records.some((entry) => entry.body === text)).toBe(true);
  expect(JSON.stringify(records)).not.toContain(legacy.secret);
  return { session, records, pages, activeIds };
}
export default scenario("imported-old-history-is-shared-readable-and-never-active", {
  tags: ["imported-history", "correspondence", "mcp", "browser", "daemon"],
  timeout: 180000,
})
  .resource(
    "daemon",
    () =>
      DaemonCase.open("daemon-imported-history", {
        agent: {
          name: "imported-test",
          acpSdk: "5.6.1",
          command: (folder) => ["perl", fixture, join(folder, "imported-agent.jsonl"), folder],
        },
        picker: () => ({ roots: [], ghq: false }),
        prepare: async (d) => {
          await writeFile(
            join(d.folder, "allow-turn-2"),
            "Finish only the real current test request.\n",
          );
        },
      }),
    { timeout: 90000 },
  )
  .step(
    "Import schema-12 evidence into two independent conversations and keep current delivery, grants, relay review and tasks separate",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const ids: string[] = [];
      for (const prompt of ["CURRENT_A_READY", "CURRENT_B_READY"]) {
        await b.page.evaluate((cwd) => {
          location.hash = `#/new/${encodeURIComponent(cwd)}`;
        }, d.worktree);
        await b.page.locator(".content-pane .draft-input").fill(prompt);
        await b.page
          .locator(".content-pane")
          .getByRole("button", { name: "Start the session", exact: true })
          .click();
        await b.page.waitForURL(/#\/session\/[a-f0-9]{32}$/);
        ids.push(new URL(b.page.url()).hash.split("/").at(-1) ?? "");
        await b.page.locator(".content-pane adroit-chat textarea").waitFor();
      }
      expect(new Set(ids).size).toBe(2);
      const mcps = await Promise.all(
        ids.map(async (id) => {
          const record = JSON.parse(
            await readFile(join(d.state, "sessions", `${id}.json`), "utf8"),
          ) as { mcp_secret: string };
          return new FilterMcp(d, record.mcp_secret);
        }),
      );
      const sessions = await mcps[0].data<Session[]>("sessions");
      const [a, recipient] = ids.map((id) => sessions.find((one) => one.id === id) as Session);
      const source = join(d.folder, "schema-12.sqlite3");
      const map = join(d.folder, "import-map.json");
      createLegacyHistory(source);
      const sourceHash = createHash("sha256")
        .update(await readFile(source))
        .digest("hex");
      await writeFile(
        map,
        JSON.stringify({
          source: "legacy-browser",
          conversations: { ab23: a.id, cd45: recipient.id },
        }),
      );
      const imported = await d.run([
        "import-correspondence",
        "--state",
        d.state,
        "--from",
        source,
        "--map",
        map,
      ]);
      expect(imported.stderr).toBe("");
      expect(
        createHash("sha256")
          .update(await readFile(source))
          .digest("hex"),
      ).toBe(sourceHash);
      const current = await mcps[0].data<{ sent: string; taken_up: boolean }>("request", {
        to: recipient.id,
        body: currentBody,
      });
      expect(current.taken_up).toBe(false);
      await d.until(async () =>
        (await native(d)).some(
          (entry) => entry.phase === "received" && entry.prompt?.[1]?.text === currentBody,
        ),
      );
      const currentNative = (await native(d)).find(
        (entry) => entry.phase === "received" && entry.prompt?.[1]?.text === currentBody,
      ) as Native;
      expect(currentNative.prompt?.[0]?.text ?? "").toContain("Information only");
      expect((await mcps[0].data<{ trees: unknown[] }>("timeline")).trees).toHaveLength(0);
      expect((await mcps[1].data<{ trees: unknown[] }>("timeline")).trees).toHaveLength(0);
      await choose(d, recipient, "Requests");
      const grant = b.page
        .locator(".details > .details-own")
        .getByRole("checkbox", { name: `Receive work requests from ${a.code}`, exact: true });
      await grant.waitFor();
      expect(await grant.isChecked()).toBe(false);
      const first = await importedPages(d, recipient);
      expect(
        first.records.some(
          (entry) =>
            entry.body === legacy.outside && (entry.text ?? "").includes("outside-reader 日本語"),
        ),
      ).toBe(true);
      expect(
        first.records.some(
          (entry) => entry.kind === "timeline" && (entry.text ?? "").includes("LEGACY_TASK 日本語"),
        ),
      ).toBe(true);
      expect(await b.page.locator(".relay-banner").isVisible()).toBe(false);
      await d.capture("daemon-imported-history-recipient-last-page");
      const second = await importedPages(d, a);
      const shared = (result: typeof first) =>
        result.records
          .filter((entry) => entry.kind !== "timeline" && entry.body !== legacy.outside)
          .map((entry) => entry.key)
          .sort();
      expect(shared(second)).toEqual(shared(first));
      await d.capture("daemon-imported-history-sender-last-page");
      await b.page.reload();
      const reloaded = await importedPages(d, a);
      expect(reloaded.records).toEqual(second.records);
      const allNative = await native(d);
      expect(JSON.stringify(allNative)).not.toContain("LEGACY_");
      expect(await b.page.locator(".relay-banner").isVisible()).toBe(false);
      b.evidence.import = {
        stdout: imported.stdout,
        sourceHash,
        sourceUnchanged: true,
        map: { ab23: a.id, cd45: recipient.id },
      };
      b.evidence.recipient = first;
      b.evidence.sender = second;
      b.evidence.reloaded = reloaded;
      b.evidence.current = { request: current, native: currentNative, noImportedNativeWords: true };
      b.evidence.mcp = mcps.map((mcp) => mcp.exchanges);
      for (const mcp of mcps) mcp.assertNoCredentialInEvidence(b.evidence);
      expect(JSON.stringify(b.evidence)).not.toContain(legacy.secret);
      await d.capture("daemon-imported-history-reloaded");
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
