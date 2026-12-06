import { describe, expect, it } from "vitest";

import { inPage, readable, slug } from "./markdown.ts";

describe("a post's HTML", () => {
  it("loses its comments and keeps its images as Markdown, the rest shown as written", () => {
    expect(
      readable('<!-- a template\nnote -->Fixed.<img width="200" alt="shot" src="https://x/a.png">'),
    ).toBe("Fixed.![shot](https://x/a.png)");
    expect(readable("<img src='https://x/b.png' />")).toBe("![](https://x/b.png)");
    expect(readable("<details>more</details>")).toBe("<details>more</details>");
  });

  it("leaves code as it was written", () => {
    const code = '```html\n<!-- marker -->\n<img src="logo.png">\n```\n`<img src="a.png">`';
    expect(readable(code)).toBe(code);
    expect(readable("~~~\n<!-- kept -->\n~~~\n<!-- gone -->")).toBe("~~~\n<!-- kept -->\n~~~\n");
  });
});

describe("a link within the drawn Markdown", () => {
  it("names the place it leads to when it leads within the same text", () => {
    expect(inPage("#usage")).toBe("usage");
    expect(inPage("#%E4%BD%BF%E3%81%84%E6%96%B9")).toBe("使い方");
    expect(inPage("#")).toBe("");
  });

  it("names none when it leads anywhere else", () => {
    expect(inPage("https://x/#a")).toBeUndefined();
    expect(inPage("docs/a.md#b")).toBeUndefined();
    expect(inPage(null)).toBeUndefined();
  });
});

describe("a heading's place", () => {
  it("is named as GitHub names it", () => {
    expect(slug("Usage")).toBe("usage");
    expect(slug("Getting Started!")).toBe("getting-started");
    expect(slug("What's new in v0.2.0?")).toBe("whats-new-in-v020");
    expect(slug("使い方 と 例")).toBe("使い方-と-例");
    expect(slug("snake_case and-dash")).toBe("snake_case-and-dash");
  });
});
