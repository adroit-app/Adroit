import type { NeovimNotice } from "@adroit-app/chat-ui/prompt-neovim";
import { describe, expect, it } from "vitest";
import { neovimLink } from "./neovim-link.ts";

/** A desktop shell that answers each command with what it was asked, and tells what the test tells. */
function shell() {
  const asked: [string, Record<string, unknown>][] = [];
  let tell: (notice: NeovimNotice) => void = () => {};
  return {
    asked,
    tell: (notice: NeovimNotice) => tell(notice),
    invoke: async (command: string, args: Record<string, unknown>) => {
      asked.push([command, args]);
      return { answered: command };
    },
    subscribe: async (handler: (notice: NeovimNotice) => void) => {
      tell = handler;
      return () => {
        tell = () => {};
      };
    },
  };
}

describe("the page's link to the Neovim the desktop app runs", () => {
  it("asks the app's neovim command, the request as it is given", async () => {
    const app = shell();
    const link = await neovimLink(app);

    const answer = await link.ask({ op: "keys", editor: "e1", keys: "a" });

    expect(app.asked).toEqual([["neovim", { request: { op: "keys", editor: "e1", keys: "a" } }]]);
    expect(answer).toEqual({ answered: "neovim" });
  });

  it("tells each listener every notice until it stops listening", async () => {
    const app = shell();
    const link = await neovimLink(app);
    const first: NeovimNotice[] = [];
    const second: NeovimNotice[] = [];
    const stopFirst = link.listen((notice) => first.push(notice));
    link.listen((notice) => second.push(notice));

    app.tell({ notice: "closed", editor: "e1" });
    stopFirst();
    app.tell({ notice: "closed", editor: "e2" });

    expect(first).toEqual([{ notice: "closed", editor: "e1" }]);
    expect(second).toEqual([
      { notice: "closed", editor: "e1" },
      { notice: "closed", editor: "e2" },
    ]);
  });

  it("stops one listening of a handler that listens twice", async () => {
    const app = shell();
    const link = await neovimLink(app);
    const heard: string[] = [];
    const handler = (notice: NeovimNotice) => heard.push(notice.editor);
    const stop = link.listen(handler);
    link.listen(handler);

    stop();
    app.tell({ notice: "closed", editor: "e1" });

    expect(heard).toEqual(["e1"]);
  });
});
