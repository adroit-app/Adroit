import { describe, expect, it } from "vitest";
import { EditorRequests } from "./editor-requests.ts";

// An editor that answers each request a little later, holding what it is typed.
function slowEditor() {
  let held = "";
  const asked: string[] = [];
  const ask = async (request: Record<string, unknown>) => {
    asked.push(String(request.op));
    await new Promise((done) => setTimeout(done, 5));
    switch (request.op) {
      case "keys":
        held += String(request.keys);
        return null;
      case "set":
        held = String(request.text);
        return null;
      case "text":
      case "close":
        return { text: held };
    }
    return null;
  };
  return { ask, asked, held: () => held };
}

describe("what is asked of an editor", () => {
  it("is asked in the order it was sent, each once the one before is answered", async () => {
    const editor = slowEditor();
    const requests = new EditorRequests(editor.ask, "e1");
    void requests.send({ op: "keys", keys: "ab" });
    void requests.send({ op: "keys", keys: "c" });
    expect(await requests.text()).toBe("abc");
  });

  it("takes what was typed before it and leaves what is typed after", async () => {
    const editor = slowEditor();
    const requests = new EditorRequests(editor.ask, "e1");
    void requests.send({ op: "keys", keys: "send me" });
    const taken = requests.take();
    void requests.send({ op: "keys", keys: "next" });
    expect(await taken).toBe("send me");
    await requests.text();
    expect(editor.held()).toBe("next");
  });

  it("takes a prompt once when asked to twice", async () => {
    const editor = slowEditor();
    const requests = new EditorRequests(editor.ask, "e1");
    void requests.send({ op: "keys", keys: "once" });
    const taken = await Promise.all([requests.take(), requests.take()]);
    expect(taken).toEqual(["once", ""]);
  });

  it("leaves blank text where it is", async () => {
    const editor = slowEditor();
    const requests = new EditorRequests(editor.ask, "e1");
    void requests.send({ op: "keys", keys: "  " });
    expect(await requests.take()).toBe("");
    expect(editor.asked).not.toContain("set");
  });

  it("goes on past a request the editor refused", async () => {
    let refuse = true;
    const requests = new EditorRequests(async (request) => {
      if (refuse) {
        refuse = false;
        throw new Error("refused");
      }
      return request.op === "text" ? { text: "still here" } : null;
    }, "e1");
    void requests.send({ op: "keys", keys: "x" });
    expect(await requests.text()).toBe("still here");
  });

  it("answers what the editor held as it closes, after what was typed", async () => {
    const editor = slowEditor();
    const requests = new EditorRequests(editor.ask, "e1");
    void requests.send({ op: "keys", keys: "last words" });
    expect(await requests.close()).toBe("last words");
  });
});
