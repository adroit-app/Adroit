import type { AdroitChat } from "@adroit-app/chat-ui";
import { describe, expect, it } from "vitest";

import {
  followKeptMarkdownImages,
  type MarkdownShown,
  markdownImages,
  markdownPolicy,
} from "./markdown-images.ts";

/** A window of the browser, with one conversation and one document shown. */
class FakeWindow implements MarkdownShown {
  readonly chats: Array<Pick<AdroitChat, "markdown">> = [{ markdown: {} }];
  readonly views: Array<{ policy: Record<string, unknown> }> = [
    { policy: { highlight: "common", localImages: "block", remoteImages: "block" } },
  ];

  querySelectorAll(selector: "adroit-chat"): Iterable<Pick<AdroitChat, "markdown">>;
  querySelectorAll(selector: "adroit-markdown"): Iterable<object>;
  querySelectorAll(selector: string): Iterable<object> {
    return selector === "adroit-chat" ? this.chats : this.views;
  }
}

describe("followKeptMarkdownImages", () => {
  it("draws a window's conversations and documents with the images chosen in another window of the browser", () => {
    const window = new FakeWindow();
    const stored = new Map<string, string>();
    let changed: ((key: string | null) => void) | undefined;
    followKeptMarkdownImages(window, { getItem: (key) => stored.get(key) ?? null }, (told) => {
      changed = told;
    });

    stored.set("adroit.markdown-images", '{"local":true,"web":false}');
    changed?.("adroit.zoom");
    expect(window.chats[0]?.markdown).toEqual({});

    changed?.("adroit.markdown-images");
    expect(window.chats[0]?.markdown).toEqual({ localImages: "inline", remoteImages: "block" });
    expect(window.views[0]?.policy).toEqual({
      highlight: "common",
      localImages: "inline",
      remoteImages: "block",
    });

    stored.clear();
    changed?.(null);
    expect(window.chats[0]?.markdown).toEqual({ localImages: "block", remoteImages: "block" });
  });
});

describe("markdownImages", () => {
  it("shows no image from the disk or the web until the user allows it", () => {
    expect(markdownImages(null)).toEqual({ local: false, web: false });
    expect(markdownImages("not json")).toEqual({ local: false, web: false });
    expect(markdownImages('{"local":"yes","web":1}')).toEqual({ local: false, web: false });
  });

  it("reads each kind the user allowed", () => {
    expect(markdownImages('{"local":true}')).toEqual({ local: true, web: false });
    expect(markdownImages('{"local":false,"web":true}')).toEqual({ local: false, web: true });
  });
});

describe("markdownPolicy", () => {
  it("draws local images within the document and loads web images only as allowed", () => {
    expect(markdownPolicy({ local: false, web: false })).toEqual({
      localImages: "block",
      remoteImages: "block",
    });
    expect(markdownPolicy({ local: true, web: true })).toEqual({
      localImages: "inline",
      remoteImages: "load",
    });
  });
});
