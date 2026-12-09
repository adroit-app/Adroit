import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect } from "@probitas-test/probitas";
import { type Browser, chromium, type Page } from "playwright";

export const screen = (kind: "dom" | "svg") => `[data-renderer="${kind}"] .term-screen`;
export const ready = "adroit-terminal-comparison[data-shot-ready='true']";

export class BrowserCase {
  readonly errors: string[] = [];
  readonly evidence: Record<string, unknown> = {};
  constructor(
    readonly browser: Browser,
    readonly page: Page,
    readonly name: string,
  ) {}

  static async open(
    name: string,
    narrow = false,
    options: { target?: string; readySelector?: string } = {},
  ): Promise<BrowserCase> {
    expect(process.platform).toBe("linux");
    expect(process.env.ADROIT_BROWSER_TEST_VM).toBe("next-adroit-plan");
    const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
    const context = await browser.newContext({
      viewport: narrow ? { width: 390, height: 844 } : { width: 1440, height: 1100 },
    });
    const page = await context.newPage();
    const test = new BrowserCase(browser, page, name);
    page.on("pageerror", (error) => test.errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") test.errors.push(message.text());
    });
    const target =
      options.target ??
      process.env.ADROIT_TERMINAL_URL ??
      new URL("../dist/terminal-comparison/comparison.html", import.meta.url).href;
    test.evidence.environment = {
      target,
      browser: browser.version(),
      platform: process.platform,
      arch: process.arch,
    };
    await page
      .goto(target)
      .then(() => page.locator(options.readySelector ?? ready).waitFor({ timeout: 45000 }))
      .catch(async (error: unknown) => {
        await test[Symbol.asyncDispose]();
        return Promise.reject(error);
      });
    return test;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    const dir = fileURLToPath(new URL("./artifacts/", import.meta.url));
    try {
      await mkdir(dir, { recursive: true });
      await this.page.screenshot({ path: `${dir}/${this.name}.png`, fullPage: true });
      await writeFile(
        `${dir}/${this.name}.json`,
        JSON.stringify({ ...this.evidence, errors: this.errors }, null, 2),
      );
    } finally {
      await this.browser.close();
    }
  }
}

export async function rows(page: Page, kind: "dom" | "svg"): Promise<string[]> {
  return page.locator(`${screen(kind)} [data-row]`).allTextContents();
}

export async function syntheticCopy(
  page: Page,
  kind: "dom" | "svg",
  text?: string,
  wholeRow = false,
) {
  return page.locator(screen(kind)).evaluate(
    (root, { wanted, wholeRow }) => {
      const selection = document.getSelection();
      const range = document.createRange();
      if (wanted) {
        const row = Array.from(root.querySelectorAll("[data-row]")).find((item) =>
          item.textContent?.includes(wanted),
        );
        const content = row?.textContent ?? "";
        const start = content.indexOf(wanted);
        const walker = document.createTreeWalker(row ?? root, NodeFilter.SHOW_TEXT);
        const nodes: Text[] = [];
        while (walker.nextNode()) nodes.push(walker.currentNode as Text);
        const point = (offset: number): [Text, number] => {
          let remaining = offset;
          for (const node of nodes) {
            if (remaining <= node.length) return [node, remaining];
            remaining -= node.length;
          }
          return [nodes[nodes.length - 1] as Text, remaining];
        };
        if (wholeRow) {
          range.selectNodeContents(row ?? root);
        } else {
          range.setStart(...point(start));
          range.setEnd(...point(start + wanted.length));
        }
      } else {
        range.selectNodeContents(root);
      }
      selection?.removeAllRanges();
      selection?.addRange(range);
      const data = new DataTransfer();
      const event = new ClipboardEvent("copy", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      });
      document.dispatchEvent(event);
      return {
        text: data.getData("text/plain"),
        prevented: event.defaultPrevented,
        selected: selection?.toString(),
        acceptance: "Synthetic ClipboardEvent only; OS clipboard was not read or granted",
      };
    },
    { wanted: text, wholeRow },
  );
}
