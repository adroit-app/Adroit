import { afterEach, describe, expect, it } from "vitest";
import { keyFile, useKeyFile } from "./keys.ts";
import { accelerator, menuKeys } from "./menu-keys.ts";

afterEach(() => useKeyFile(undefined));

const use = (text: string) => {
  const file = keyFile(text);
  if (typeof file === "string") throw new Error(file);
  useKeyFile(file);
};

describe("menuKeys", () => {
  it("shows each action's Command chord in the menu, as the page binds it", () => {
    const keys = menuKeys();

    expect(keys["tree.toggle"]).toBe("Cmd+B");
    expect(keys["settings.open"]).toBe("Cmd+,");
    expect(keys["tab.close"]).toBe("Cmd+W");
    expect(keys["tab.1"]).toBe("Cmd+1");
  });

  it("leaves out keys pressed one after another, and keys without Command", () => {
    const keys = menuKeys();

    expect(keys["pane.rows"]).toBeUndefined();
    expect(keys["keys.help"]).toBeUndefined();
    expect(keys["tab.next"]).toBeUndefined();
  });

  it("leaves out the keys that stop, which a field beside the conversation and a dialog take", () => {
    expect(menuKeys()["session.stop"]).toBeUndefined();
  });

  it("follows a keys.toml that binds a chord elsewhere or takes it away, its own chord first", () => {
    use('[global]\n"Mod+b" = "none"\n"Mod+t" = "tree.toggle"\n"Mod+d" = "filter"');

    const keys = menuKeys();

    expect(keys["tree.toggle"]).toBe("Cmd+T");
    expect(keys.filter).toBe("Cmd+D");
    expect(keys["details.toggle"]).toBeUndefined();
  });

  it("leaves out a chord an area binds to something else, which the menu would take from it", () => {
    use('[tree]\n"Mod+b" = "cursor.down"');

    expect(menuKeys()["tree.toggle"]).toBeUndefined();
  });
});

describe("accelerator", () => {
  it("writes a chord as the menu reads it", () => {
    expect(accelerator("Mod+b")).toBe("Cmd+B");
    expect(accelerator("Mod+B")).toBe("Cmd+Shift+B");
    expect(accelerator("Mod+Alt+=")).toBe("Cmd+Alt+=");
    expect(accelerator("Mod+Enter")).toBe("Cmd+Enter");
  });

  it("is nothing for a chord without Command or a key the menu cannot name", () => {
    expect(accelerator("Ctrl+b")).toBeUndefined();
    expect(accelerator("Mod+ArrowUp")).toBeUndefined();
    expect(accelerator("Mod+b c")).toBeUndefined();
  });
});
