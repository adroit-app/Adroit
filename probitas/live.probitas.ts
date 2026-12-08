import { expect, scenario } from "@probitas-test/probitas";
import type { Page } from "playwright";
import { BrowserCase } from "./browser.ts";

const liveReady = '.term-live-fixture[data-live-ready="true"]';
const input = 'textarea[aria-label="Terminal input"]';
const target =
  process.env.ADROIT_LIVE_TERMINAL_URL ??
  new URL(
    "../dist/storybook/iframe.html?id=terminal--live-input&viewMode=story&globals=theme:dark",
    import.meta.url,
  ).href;
const live = (name: string) =>
  scenario(`live-${name}`, { tags: ["terminal", "browser", "live"] }).resource("browser", () =>
    BrowserCase.open(`live-${name}`, false, {
      target,
      readySelector: liveReady,
    }),
  );

async function frames(page: Page): Promise<string[]> {
  return (await page.locator("ol.live-frames > li").allTextContents()).map((value) => value.trim());
}
async function expected(page: Page): Promise<Record<string, string>> {
  return JSON.parse(
    (await page.locator('script.live-expected[type="application/json"]').textContent()) ?? "null",
  );
}
async function waitForFrame(page: Page, value: string, timeout = 30000): Promise<void> {
  await page.waitForFunction(
    (frame) =>
      Array.from(document.querySelectorAll("ol.live-frames > li")).some(
        (node) => node.textContent?.trim() === frame,
      ),
    value,
    { timeout },
  );
}
async function inputFrames(page: Page, oracle: Record<string, string>): Promise<string[]> {
  const incidental = new Set([oracle.focus_true, oracle.focus_false, oracle.next_frame]);
  return (await frames(page)).filter((value) => !incidental.has(value));
}
async function prepare(page: Page): Promise<Record<string, string>> {
  const oracle = await expected(page);
  await page.locator(".live-clear").click();
  await page.locator(liveReady).waitFor();
  await page.locator(input).focus();
  return oracle;
}

async function dragJapanese(page: Page): Promise<string> {
  const bounds = await page.locator('.term-dom [data-row="2"]').boundingBox();
  expect(bounds).not.toBeNull();
  const box = bounds as NonNullable<typeof bounds>;
  await page.mouse.move(box.x + 1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 20,
  });
  await page.mouse.up();
  return page.evaluate(() => document.getSelection()?.toString() ?? "");
}

export default [
  live("native-worker")
    .step(
      "Render the native Japanese trace through the live byte-stream worker",
      async ({ resources: { browser: b } }) => {
        const rendered = await b.page.locator(".term-dom [data-row]").allTextContents();
        expect(rendered).toHaveLength(18);
        expect(rendered.join("\n")).toContain("日本語の幅").toContain("café").toContain("🐈");
        expect(b.page.workers().length).toBeGreaterThan(0);
        expect(await b.page.locator(".live-state").textContent()).toBe("connected");
        expect(await b.page.locator(".live-program").textContent()).toBe("running");
        expect(b.errors).toHaveLength(0);
        b.evidence.nativeRows = rendered;
        b.evidence.workerCount = b.page.workers().length;
      },
    )
    .build(),
  live("initial-focus")
    .step(
      "Forward focus acquired before font and worker initialization",
      async ({ resources: { browser: b } }) => {
        const oracle = await expected(b.page);
        const initial = await frames(b.page);
        b.evidence.initialFocus = {
          frames: initial,
          expected: oracle.focus_true,
        };
        expect(
          await b.page.locator(input).evaluate((node) => document.activeElement === node),
        ).toBe(true);
        expect(initial).toContain(oracle.focus_true);
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  ...(["backspace", "delete"] as const).map((name) =>
    live(`virtual-${name}`)
      .step(
        "Encode virtual keyboard deletion from cancelable beforeinput",
        async ({ resources: { browser: b } }) => {
          const oracle = await prepare(b.page);
          const prevented = await b.page.locator(input).evaluate(
            (element, type) => {
              const event = new InputEvent("beforeinput", {
                bubbles: true,
                cancelable: true,
                inputType: type,
                isComposing: false,
              });
              element.dispatchEvent(event);
              return event.defaultPrevented;
            },
            name === "backspace" ? "deleteContentBackward" : "deleteContentForward",
          );
          await b.page.keyboard.press("a");
          await waitForFrame(b.page, oracle.release_a as string);
          const sent = await inputFrames(b.page, oracle);
          b.evidence.virtualDeletion = {
            name,
            prevented,
            actual: sent,
            expected: [oracle[name], oracle[`release_${name}`]],
            acceptance:
              "Synthetic virtual-keyboard beforeinput event; native mobile keyboard was not exercised",
          };
          expect(prevented).toBe(true);
          expect(sent).toEqual([
            oracle[name],
            oracle[`release_${name}`],
            oracle.key_a,
            oracle.release_a,
          ]);
          expect(b.errors).toHaveLength(0);
        },
      )
      .build(),
  ),
  live("keyboard")
    .step(
      "Encode real printable and control key presses and releases once",
      async ({ resources: { browser: b } }) => {
        const oracle = await prepare(b.page);
        await b.page.keyboard.press("a");
        await b.page.keyboard.press("Control+c");
        await waitForFrame(b.page, oracle.release_control_c as string);
        const sent = await inputFrames(b.page, oracle);
        b.evidence.frames = { actual: sent, nativeExpected: oracle };
        expect(sent).toEqual([
          oracle.key_a,
          oracle.release_a,
          oracle.control_c,
          oracle.release_control_c,
        ]);
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  ...[false, true].map((delayedFinalInput) =>
    live(delayedFinalInput ? "ime-delayed-final" : "ime")
      .step(
        "Commit synthetic IME composition plus its final input only once",
        async ({ resources: { browser: b } }) => {
          const oracle = await prepare(b.page);
          await b.page.locator(input).evaluate(async (element, delayed) => {
            const textarea = element as HTMLTextAreaElement;
            textarea.dispatchEvent(
              new CompositionEvent("compositionstart", {
                bubbles: true,
                data: "",
              }),
            );
            textarea.value = "日本語";
            textarea.dispatchEvent(
              new InputEvent("input", {
                bubbles: true,
                data: "日本語",
                inputType: "insertCompositionText",
                isComposing: true,
              }),
            );
            textarea.dispatchEvent(
              new CompositionEvent("compositionend", {
                bubbles: true,
                data: "日本語",
              }),
            );
            if (delayed) {
              await Promise.resolve();
              textarea.value = "日本語";
            }
            textarea.dispatchEvent(
              new InputEvent("input", {
                bubbles: true,
                data: "日本語",
                inputType: "insertText",
                isComposing: false,
              }),
            );
          }, delayedFinalInput);
          // A later key release is an ordering barrier for both composition events.
          await b.page.keyboard.press("a");
          await waitForFrame(b.page, oracle.release_a as string);
          const sent = await inputFrames(b.page, oracle);
          b.evidence.ime = {
            actual: sent,
            expected: oracle.ime,
            delayedFinalInput,
            acceptance:
              "Synthetic DOM composition/input event sequence; native OS IME was not exercised",
          };
          expect(sent).toEqual([oracle.ime, oracle.key_a, oracle.release_a]);
          expect(b.errors).toHaveLength(0);
        },
      )
      .build(),
  ),
  live("paste")
    .step(
      "Encode a synthetic plaintext paste without OS clipboard access",
      async ({ resources: { browser: b } }) => {
        const oracle = await prepare(b.page);
        const prevented = await b.page.locator(input).evaluate((element) => {
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/plain", "paste 日本語\nline2");
          const event = new ClipboardEvent("paste", {
            bubbles: true,
            cancelable: true,
            clipboardData,
          });
          element.dispatchEvent(event);
          return event.defaultPrevented;
        });
        await b.page.keyboard.press("a");
        await waitForFrame(b.page, oracle.release_a as string);
        const sent = await inputFrames(b.page, oracle);
        b.evidence.paste = {
          actual: sent,
          expected: oracle.paste,
          acceptance: "Synthetic ClipboardEvent only; OS clipboard was not read or granted",
        };
        expect(prevented).toBe(true);
        expect(sent).toEqual([oracle.paste, oracle.key_a, oracle.release_a]);
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  live("resize")
    .step(
      "Resize the actual viewport and emit a new raw frame",
      async ({ resources: { browser: b } }) => {
        const oracle = await expected(b.page);
        const before = await b.page.locator(".live-stage").boundingBox();
        const beforeFrames = await frames(b.page);
        await b.page.locator(".live-resize").click();
        await b.page.locator(liveReady).waitFor();
        await b.page.waitForFunction(
          () => (document.querySelector(".live-stage")?.getBoundingClientRect().width ?? 0) >= 800,
        );
        await b.page.waitForFunction(
          (count) => document.querySelectorAll("ol.live-frames > li").length > count,
          beforeFrames.length,
        );
        const after = await b.page.locator(".live-stage").boundingBox();
        const sent = await frames(b.page);
        const controls = new Set([oracle.focus_true, oracle.focus_false, oracle.next_frame]);
        const additional = sent.slice(beforeFrames.length).filter((value) => !controls.has(value));
        b.evidence.resize = {
          before,
          after,
          framesBefore: beforeFrames,
          framesAfter: sent,
          additionalNoncontrolFrames: additional,
          acceptance:
            "Viewport resize and native-encoded output only; fixture does not emulate daemon geometry responses",
        };
        expect(before?.width).toBe(640);
        expect(after?.width).toBe(800);
        expect(after?.height).toBe(before?.height);
        expect(additional.some((value) => !beforeFrames.includes(value))).toBe(true);
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
  live("detach-reconnect")
    .step(
      "Detach the attachment while retaining the fixture program",
      async ({ resources: { browser: b } }) => {
        const rendered = await b.page.locator(".term-dom [data-row]").allTextContents();
        await b.page.locator(".live-detach").click();
        await b.page.waitForFunction(
          () => document.querySelector(".live-state")?.textContent === "detached",
        );
        expect(await b.page.locator(".live-program").textContent()).toBe("running");
        expect(b.errors).toHaveLength(0);
        return rendered;
      },
    )
    .step(
      "Reconnect the retained program, restore its trace and accept keyboard input",
      async ({ resources: { browser: b }, previous }) => {
        await b.page.locator(".live-reconnect").click();
        await b.page.locator(liveReady).waitFor();
        await b.page.waitForFunction(
          () => document.querySelector(".live-state")?.textContent === "connected",
        );
        expect(await b.page.locator(".term-dom [data-row]").allTextContents()).toEqual(previous);
        expect(await b.page.locator(".live-program").textContent()).toBe("running");
        const oracle = await prepare(b.page);
        await b.page.keyboard.press("a");
        await waitForFrame(b.page, oracle.release_a as string);
        const sent = await inputFrames(b.page, oracle);
        expect(sent).toEqual([oracle.key_a, oracle.release_a]);
        expect(b.errors).toHaveLength(0);
        b.evidence.reconnect = {
          rows: previous,
          frames: sent,
          fixtureProgramRetained: true,
        };
      },
    )
    .build(),
  ...(["keyboard", "paste"] as const).map((kind) =>
    live(`selected-${kind}`)
      .step(
        "Accept new input immediately after native output selection without refocusing",
        async ({ resources: { browser: b } }) => {
          const oracle = await prepare(b.page);
          const selected = await dragJapanese(b.page);
          expect(selected).toContain("日本語の幅");
          const activeBefore = await b.page.evaluate(() => ({
            tag: document.activeElement?.tagName,
            className: document.activeElement?.className,
          }));
          let prevented: boolean | undefined;
          if (kind === "paste") {
            prevented = await b.page.evaluate(() => {
              const clipboardData = new DataTransfer();
              clipboardData.setData("text/plain", "paste 日本語\nline2");
              const event = new ClipboardEvent("paste", {
                bubbles: true,
                cancelable: true,
                clipboardData,
              });
              document.activeElement?.dispatchEvent(event);
              return event.defaultPrevented;
            });
          }
          await b.page.keyboard.press("a");
          let sent: string[] = [];
          try {
            await waitForFrame(b.page, oracle.release_a as string, 5000);
          } finally {
            sent = await inputFrames(b.page, oracle);
            b.evidence.afterSelection = {
              kind,
              selected,
              activeBefore,
              prevented,
              actual: sent,
              nativeExpected: oracle,
              acceptance:
                kind === "paste"
                  ? "Native pointer selection followed by synthetic paste on activeElement and real keyboard input; OS clipboard was not read or granted"
                  : "Native pointer selection followed by real keyboard input without refocusing",
            };
          }
          expect(sent).toEqual(
            kind === "paste"
              ? [oracle.paste, oracle.key_a, oracle.release_a]
              : [oracle.key_a, oracle.release_a],
          );
          if (kind === "paste") expect(prevented).toBe(true);
          expect(b.errors).toHaveLength(0);
        },
      )
      .build(),
  ),
  live("focused-selection-copy")
    .step(
      "Keep native pointer selection and copy repair usable with keyboard input focused",
      async ({ resources: { browser: b } }) => {
        await prepare(b.page);
        expect(
          await b.page.locator(input).evaluate((node) => document.activeElement === node),
        ).toBe(true);
        const selected = await dragJapanese(b.page);
        const copied = await b.page.evaluate(() => {
          const clipboardData = new DataTransfer();
          const event = new ClipboardEvent("copy", {
            bubbles: true,
            cancelable: true,
            clipboardData,
          });
          document.dispatchEvent(event);
          return {
            text: clipboardData.getData("text/plain"),
            prevented: event.defaultPrevented,
          };
        });
        const focusedAtCopy = await b.page
          .locator(input)
          .evaluate((node) => document.activeElement === node);
        b.evidence.selection = {
          focusedAtCopy,
          selected,
          copied,
          acceptance:
            "Native pointer selection with synthetic copy; OS clipboard was not read or granted",
        };
        expect(selected).toContain("日本語の幅");
        expect(copied).toHaveProperty("prevented", true);
        expect(copied.text).toContain("日本語の幅");
        expect(b.errors).toHaveLength(0);
      },
    )
    .build(),
];
