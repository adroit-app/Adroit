import type { AttachedImage } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { CarriedImages } from "./carried-images.ts";

const image = (name: string): AttachedImage => ({
  id: name,
  name,
  mimeType: "image/png",
  data: "AAH/",
  size: 3,
});

/** A view that takes images in at once, and those it took. */
function view() {
  const files: File[] = [];
  return {
    files,
    names: () => files.map((file) => file.name),
    attach: async (added: File[]) => {
      files.push(...added);
    },
  };
}

describe("images attached in a view that is opened anew", () => {
  it("go to the next view of their pane once, as the files they were", async () => {
    const carried = new CarriedImages();
    carried.hold("p1", [image("shot.png")]);
    const [other, next, later] = [view(), view(), view()];

    await carried.handOver("p2", other.attach);
    await carried.handOver("p1", next.attach);
    await carried.handOver("p1", later.attach);

    expect(other.names()).toEqual([]);
    expect(next.names()).toEqual(["shot.png"]);
    expect(later.names()).toEqual([]);
    const [file] = next.files;
    expect(file?.type).toBe("image/png");
    expect([...new Uint8Array((await file?.arrayBuffer()) ?? new ArrayBuffer(0))]).toEqual([
      0, 1, 255,
    ]);
  });

  it("go on to a third view, each once, when the second closes before it took them all in", async () => {
    const carried = new CarriedImages();
    carried.hold("p1", [image("one.png"), image("two.png"), image("three.png")]);
    const taken: string[] = [];
    let takeSecond = () => {};
    const second = carried.handOver("p1", async ([file]) => {
      if (file?.name === "two.png")
        await new Promise<void>((resolve) => {
          takeSecond = resolve;
        });
      taken.push(file?.name ?? "");
    });
    await expect.poll(() => taken).toEqual(["one.png"]);

    carried.hold("p1", [image("one.png")]);
    const third = view();
    const handing = carried.handOver("p1", third.attach);
    takeSecond();
    await Promise.all([second, handing]);

    expect(third.names()).toEqual(["one.png", "two.png", "three.png"]);
    expect(taken).not.toContain("three.png");
  });

  it("stay for the next view when one ends before taking them in", async () => {
    const carried = new CarriedImages();
    carried.hold("p1", [image("shot.png")]);
    await expect(
      carried.handOver("p1", () => Promise.reject(new Error("the session ended"))),
    ).rejects.toThrow("the session ended");

    const next = view();
    await carried.handOver("p1", next.attach);
    expect(next.names()).toEqual(["shot.png"]);
  });

  it("are gone once their pane shows something else", async () => {
    const carried = new CarriedImages();
    carried.hold("p1", [image("shot.png")]);
    carried.drop("p1");
    const next = view();
    await carried.handOver("p1", next.attach);
    expect(next.names()).toEqual([]);
  });
});
