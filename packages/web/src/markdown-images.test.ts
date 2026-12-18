import { describe, expect, it } from "vitest";

import { markdownImages, markdownPolicy } from "./markdown-images.ts";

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
