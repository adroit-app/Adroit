import type { CompletionItem, CompletionProvider, FileFinder } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import {
  type DraftStart,
  draftPaths,
  type HostReply,
  machineHost,
  offerSessionPaths,
} from "./chat-host.ts";

/** A machine that answers each `host` request with `reply`, keeping what it was asked. */
function machine(reply: HostReply) {
  const asked: [string, unknown][] = [];
  return {
    asked,
    ask: async <Reply>(name: string, request: unknown): Promise<Reply> => {
      asked.push([name, request]);
      return reply as Reply;
    },
  };
}

describe("the Chat's requests of its host, answered by the session's machine", () => {
  it("names the request and its arguments on a host stream", async () => {
    const link = machine({ op: "answered", value: [] });

    await machineHost(link).invoke("find_files", { root: "/work", path: "a.ts" });

    expect(link.asked).toEqual([
      ["host", { command: "find_files", args: { root: "/work", path: "a.ts" } }],
    ]);
  });

  it("asks a request with no arguments with none", async () => {
    const link = machine({ op: "answered", value: null });

    await machineHost(link).invoke("image_actions");

    expect(link.asked).toEqual([["host", { command: "image_actions", args: null }]]);
  });

  it("resolves with the value the machine answered", async () => {
    const link = machine({ op: "answered", value: ["/work/src/a.ts"] });

    const found = await machineHost(link).invoke<string[]>("find_files", {
      root: "/work",
      path: "a.ts",
    });

    expect(found).toEqual(["/work/src/a.ts"]);
  });

  it("rejects with why the machine refused", async () => {
    const link = machine({ op: "refused", reason: "work is not an absolute path" });

    await expect(machineHost(link).invoke("complete_path", { root: "work" })).rejects.toThrow(
      "work is not an absolute path",
    );
  });
});

describe("the session's paths offered in the Chat", () => {
  /** What `offerSessionPaths` sets on `<adroit-chat>`. */
  function chat(providers: CompletionProvider[] = []) {
    return {
      cwd: null as string | null,
      completionProviders: providers,
      fileFinder: null as FileFinder | null,
    };
  }

  it("completes `@` from the session's folder on its machine", async () => {
    const link = machine({
      op: "answered",
      value: [{ label: "src/", insertText: "@src/", kind: "directory" }],
    });
    const shown = chat();

    offerSessionPaths(shown, machineHost(link), "/work");
    const items = await shown.completionProviders[0]?.complete("s", {
      signal: new AbortController().signal,
    });

    expect(shown.cwd).toBe("/work");
    expect(items).toEqual([{ label: "src/", insertText: "@src/", kind: "directory" }]);
    expect(link.asked).toEqual([
      ["host", { command: "complete_path", args: { root: "/work", query: "s", hidden: "typed" } }],
    ]);
  });

  it("finds a clicked path under the session's folder on its machine", async () => {
    const link = machine({ op: "answered", value: ["/work/src/a.ts"] });
    const shown = chat();

    offerSessionPaths(shown, machineHost(link), "/work");
    const found = await shown.fileFinder?.find("a.ts");

    expect(found).toEqual(["/work/src/a.ts"]);
    expect(link.asked).toEqual([
      ["host", { command: "find_files", args: { root: "/work", path: "a.ts" } }],
    ]);
  });

  it("keeps the other completions and replaces the paths of the session shown before", () => {
    const other: CompletionProvider = { trigger: "@", complete: async () => [] };
    const shown = chat([other]);
    const host = machineHost(machine({ op: "answered", value: [] }));

    offerSessionPaths(shown, host, "/work");
    const before = shown.completionProviders[1];
    offerSessionPaths(shown, host, "/next");

    expect(shown.completionProviders).toHaveLength(2);
    expect(shown.completionProviders[0]).toBe(other);
    expect(shown.completionProviders[1]).not.toBe(before);
    expect(shown.cwd).toBe("/next");
  });
});

describe("the paths offered in a new session's draft", () => {
  const signal = new AbortController().signal;
  const found = (insertText: string, uri: string): CompletionItem => ({
    label: insertText,
    insertText,
    kind: "file",
    uri,
  });

  /** A draft starting in `starts`, whose machine answers `item`, and that item as it lists it. */
  async function drafted(starts: DraftStart, item: CompletionItem) {
    const link = machine({ op: "answered", value: [item] });
    const paths = draftPaths(machineHost(link), () => starts);
    const [listed] = (await paths.complete("a", { signal })) as CompletionItem[];
    return { link, paths, listed: listed as CompletionItem };
  }

  it("completes from the folder chosen as the user types", async () => {
    const starts = { cwd: "/work", worktree: false };
    const { link, paths } = await drafted(starts, found("@a.ts", "file:///work/a.ts"));

    starts.cwd = "/next";
    await paths.complete("b", { signal });

    expect(link.asked.map(([, asked]) => asked)).toEqual([
      { command: "complete_path", args: { root: "/work", query: "a", hidden: "typed" } },
      { command: "complete_path", args: { root: "/next", query: "b", hidden: "typed" } },
    ]);
  });

  it("asks the machine nothing for a scratch folder", async () => {
    const link = machine({ op: "answered", value: [] });
    const paths = draftPaths(machineHost(link), () => ({ cwd: "", worktree: false }));

    expect(await paths.complete("a", { signal })).toEqual([]);
    expect(link.asked).toEqual([]);
  });

  it("sends a file as a link while the session starts where it was found", async () => {
    const { paths, listed } = await drafted(
      { cwd: "/work", worktree: false },
      found("@a.ts", "file:///work/a.ts"),
    );

    expect(await paths.resolve?.(listed, { signal })).toMatchObject({
      type: "resource_link",
      uri: "file:///work/a.ts",
    });
  });

  it("sends no link to a file of another folder than the session starts in", async () => {
    const starts = { cwd: "/work", worktree: false };
    const { paths, listed } = await drafted(starts, found("@a.ts", "file:///work/a.ts"));

    starts.cwd = "/next";

    expect(await paths.resolve?.(listed, { signal })).toEqual([]);
  });

  it("sends a new worktree no link into the folder it is made from, but one to a file outside", async () => {
    const starts = { cwd: "/work", worktree: true };
    const inside = await drafted(starts, found("@a.ts", "file:///work/a.ts"));
    const outside = await drafted(starts, found("@../b.ts", "file:///b.ts"));

    expect(await inside.paths.resolve?.(inside.listed, { signal })).toEqual([]);
    expect(await outside.paths.resolve?.(outside.listed, { signal })).toMatchObject({
      uri: "file:///b.ts",
    });
  });
});
