import { describe, expect, it } from "vitest";
import { FileClipboard } from "./file-clipboard.ts";

function fixture(desktop = true, counts = true) {
  let change = 0;
  const system = {
    files: [] as string[],
    refuses: false,
    copy(files: string[]) {
      system.files = files;
      change += 1;
    },
  };
  const held = () => ({ files: system.files, change: counts ? change : null });
  const texts: string[] = [];
  const clipboard = new FileClipboard(
    async (text) => {
      texts.push(text);
      system.copy([]);
    },
    desktop
      ? {
          machine: () => "home",
          write: async (paths) => {
            if (system.refuses) throw new Error("refused");
            // As macOS does, naming the same files its own way.
            system.copy(paths.map((path) => `/private${path}`));
            return held();
          },
          read: async () => held(),
        }
      : undefined,
  );
  return { clipboard, system, texts };
}

describe("FileClipboard", () => {
  it("puts files of the app's machine on the system's clipboard as files", async () => {
    const { clipboard, system, texts } = fixture();
    const clip = { machine: "home", paths: ["/w/a"], moving: true };
    await clipboard.hold(clip);
    expect(system.files).toEqual(["/private/w/a"]);
    expect(texts).toEqual([]);
    expect(await clipboard.held()).toEqual(clip);
  });

  it("puts the paths there of files on another machine, or in a browser", async () => {
    for (const [desktop, machine] of [
      [true, "studio"],
      [false, "home"],
    ] as const) {
      const { clipboard, texts } = fixture(desktop);
      const clip = { machine, paths: ["/w/a", "/w/日本語"], moving: false };
      await clipboard.hold(clip);
      expect(texts).toEqual(["/w/a\n/w/日本語"]);
      expect(await clipboard.held()).toEqual(clip);
    }
  });

  it("gives the files another program copied since, as a copy", async () => {
    const { clipboard, system } = fixture();
    await clipboard.hold({ machine: "studio", paths: ["/w/a"], moving: true });
    system.copy(["/Users/me/photo.png"]);
    expect(await clipboard.held()).toEqual({
      machine: "home",
      paths: ["/Users/me/photo.png"],
      moving: false,
    });
  });

  it("gives as a copy the very files that were cut here, once another program copied them", async () => {
    const { clipboard, system } = fixture();
    await clipboard.hold({ machine: "home", paths: ["/w/a"], moving: true });
    system.copy([...system.files]);
    expect(await clipboard.held()).toEqual({
      machine: "home",
      paths: ["/private/w/a"],
      moving: false,
    });
  });

  it("tells by the files what was copied since where the system counts no changes", async () => {
    const { clipboard, system } = fixture(true, false);
    const clip = { machine: "home", paths: ["/w/a"], moving: true };
    await clipboard.hold(clip);
    expect(await clipboard.held()).toEqual(clip);
    system.copy(["/w/b"]);
    expect(await clipboard.held()).toEqual({ machine: "home", paths: ["/w/b"], moving: false });
  });

  it("gives what was copied here when the system did not take it", async () => {
    const { clipboard, system } = fixture();
    system.copy(["/older"]);
    system.refuses = true;
    const clip = { machine: "home", paths: ["/w/a"], moving: false };
    await expect(clipboard.hold(clip)).rejects.toThrow("refused");
    expect(await clipboard.held()).toEqual(clip);
  });

  it("holds nothing more once what was cut moved, though the system still names it", async () => {
    const { clipboard } = fixture();
    const clip = { machine: "home", paths: ["/w/a"], moving: true };
    await clipboard.hold(clip);
    clipboard.moved(clip, { op: "transferred", paths: ["/d/a"], skipped: [] });
    expect(await clipboard.held()).toBeUndefined();
  });

  it("may hold something in a browser only once something was copied", async () => {
    const { clipboard } = fixture(false);
    expect(clipboard.mayHold).toBe(false);
    await clipboard.hold({ machine: "home", paths: ["/w/a"], moving: false });
    expect(clipboard.mayHold).toBe(true);
    expect(fixture().clipboard.mayHold).toBe(true);
  });
});
