import { expect, scenario } from "@probitas-test/probitas";
import { DaemonCase } from "./daemon.ts";

export default scenario("daemon-layout-delayed-fonts", {
  tags: ["layout", "terminal", "browser", "daemon"],
  timeout: 120000,
})
  .resource("daemon", () => DaemonCase.open("daemon-layout-fonts"), { timeout: 90000 })
  .step(
    "Keep a pending terminal attachment usable when its tab is hidden while fonts load",
    async ({ resources: { daemon: d } }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      const draftTab = await b.page
        .locator('.content-tabs [role="tab"][aria-selected="true"]')
        .getAttribute("data-tab-id");
      expect(draftTab).not.toBeNull();
      await b.page.evaluate(() => {
        const original = document.fonts.load.bind(document.fonts);
        let resume = () => {};
        const held = new Promise<void>((resolve) => {
          resume = resolve;
        });
        const gate = {
          calls: 0,
          release() {
            document.fonts.load = original;
            resume();
          },
        };
        (window as typeof window & { __adroitFontGate: typeof gate }).__adroitFontGate = gate;
        document.fonts.load = (font, text) => {
          const loading = original(font, text);
          if (!font.includes("Adroit Terminal")) return loading;
          gate.calls++;
          return loading.then(async (faces) => {
            await held;
            return faces;
          });
        };
      });
      await b.page.locator(`.list-row.terminal[data-key="terminal:${d.seed}"]`).click();
      await b.page.locator('.content-pane .term-view[data-state="opening"]').waitFor();
      const terminalTab = await b.page
        .locator('.content-tabs [role="tab"][aria-selected="true"]')
        .getAttribute("data-tab-id");
      expect(terminalTab).not.toBeNull().not.toBe(draftTab);
      await b.page.waitForFunction(
        () =>
          (window as typeof window & { __adroitFontGate: { calls: number } }).__adroitFontGate
            .calls > 0,
      );
      await b.page.locator(`.content-tabs [role="tab"][data-tab-id="${draftTab}"]`).click();
      expect(
        await b.page.locator('.content-kept-pane .term-view[data-state="opening"]').count(),
      ).toBe(1);
      const delayedRequests = await b.page.evaluate(() => {
        const gate = (
          window as typeof window & { __adroitFontGate: { calls: number; release(): void } }
        ).__adroitFontGate;
        gate.release();
        return gate.calls;
      });
      await b.page.evaluate(() => document.fonts.ready.then(() => undefined));
      await b.page.locator(`.content-tabs [role="tab"][data-tab-id="${terminalTab}"]`).click();
      await b.page
        .locator('.content-pane .term-view[data-state="connected"]')
        .waitFor({ timeout: 10000 });
      const input = b.page.locator('.content-pane textarea[aria-label="Terminal input"]');
      await input.focus();
      await b.page.keyboard.type("printf 'FONTS_RETURNED\\n'");
      await b.page.keyboard.press("Enter");
      await b.page.waitForFunction(() =>
        Array.from(document.querySelectorAll(".content-pane .term-dom [data-row]")).some(
          (row) => row.textContent?.trimEnd() === "FONTS_RETURNED",
        ),
      );
      expect(await d.list()).toContain(d.seed);
      expect(b.errors).toHaveLength(0);
      b.evidence.delayedFonts = { delayedRequests, draftTab, terminalTab, terminal: d.seed };
      await d.capture("daemon-layout-fonts-reopened");
      return { terminal: d.seed };
    },
  )
  .step(
    "Stop the shell after delayed font recovery and clean the disposable server",
    async ({ resources: { daemon: d }, previous }) => {
      const b = d.browser as NonNullable<typeof d.browser>;
      expect(previous.terminal).toBe(d.seed);
      await b.page.getByRole("button", { name: "Stop terminal", exact: true }).click();
      await d.until(async () => !(await d.list()).includes(previous.terminal));
      expect(b.errors).toHaveLength(0);
      await d[Symbol.asyncDispose]();
      expect(d.evidence.terminalsAfterCleanup).toBe("");
      expect(d.evidence.ownedAfterCleanup).toHaveLength(0);
      expect(d.evidence.trackedPidsAfterCleanup).toHaveLength(0);
    },
  )
  .build();
