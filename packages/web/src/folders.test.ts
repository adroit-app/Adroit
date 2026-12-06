import { describe, expect, it } from "vitest";
import { browse, type FileReply, places } from "./folders.ts";

/** A machine with the folders given, each listing the entries named. */
function machine(folders: Record<string, Array<[string, boolean]>>, home = "/home/me") {
  const asked: Array<string | null> = [];
  const list = async (path: string | null, hidden: boolean): Promise<FileReply> => {
    asked.push(path);
    const at = path ?? home;
    const entries = folders[at];
    if (!entries) return { op: "refused", reason: `${at}: No such file or directory` };
    const parent = at === "/" ? undefined : at.slice(0, at.lastIndexOf("/")) || "/";
    return {
      op: "listed",
      path: at,
      parent,
      entries: entries
        .filter(([name]) => hidden || !name.startsWith("."))
        .map(([name, directory]) => ({ name, directory })),
      truncated: false,
    };
  };
  return { list, asked };
}

describe("browsing the machine's folders", () => {
  it("shows the folder's folders and not its files", async () => {
    const { list } = machine({
      "/src": [
        ["api", true],
        ["README.md", false],
        ["web", true],
      ],
    });

    const shown = await browse(list, "/src", false);

    expect(shown).toEqual({
      path: "/src",
      parent: "/",
      folders: ["api", "web"],
      truncated: false,
      problem: null,
    });
  });

  it("starts from the home folder when no folder is written", async () => {
    const { list } = machine({ "/home/me": [["src", true]] });

    expect((await browse(list, "", false)).path).toBe("/home/me");
  });

  it("starts from the folder above a name only partly written", async () => {
    const { list } = machine({ "/src": [["api", true]] });

    const shown = await browse(list, "/src/ap", false);

    expect(shown.path).toBe("/src");
    expect(shown.problem).toBeNull();
  });

  it("falls back to the home folder, saying why, when neither is there", async () => {
    const { list } = machine({ "/home/me": [["src", true]] });

    const shown = await browse(list, "/gone/away", false);

    expect(shown.path).toBe("/home/me");
    expect(shown.problem).toBe("/gone/away: No such file or directory");
  });

  it("says why when not even the home folder can be listed", async () => {
    const { list } = machine({});

    const shown = await browse(list, "", false);

    expect(shown).toEqual({
      path: "",
      parent: null,
      folders: [],
      truncated: false,
      problem: "/home/me: No such file or directory",
    });
  });

  it("shows hidden folders when asked to", async () => {
    const { list } = machine({
      "/src": [
        [".config", true],
        ["api", true],
      ],
    });

    expect((await browse(list, "/src", true)).folders).toEqual([".config", "api"]);
  });
});

describe("the places offered", () => {
  const sessions = [
    { cwd: "/src/api", started: 10 },
    { cwd: "/src/web", started: 12 },
    { cwd: "/src/api", started: 11 },
  ];
  const repositories = ["/ghq/github.com/o/api", "/ghq/github.com/o/Web", "/ghq/gitlab.com/p/api"];

  it("are the folders sessions worked in, latest first, and every repository", () => {
    expect(places(sessions, repositories, "")).toEqual({
      recent: ["/src/web", "/src/api"],
      repositories,
      more: 0,
    });
  });

  it("are narrowed to those holding every word typed, in any case", () => {
    expect(places(sessions, repositories, " WEB ")).toEqual({
      recent: ["/src/web"],
      repositories: ["/ghq/github.com/o/Web"],
      more: 0,
    });
    expect(places(sessions, repositories, "github api").repositories).toEqual([
      "/ghq/github.com/o/api",
    ]);
  });

  it("stop at a screenful, saying how many more there are", () => {
    const many = Array.from({ length: 70 }, (_, n) => `/ghq/r${n}`);
    const offered = places([], many, "");
    expect(offered.repositories).toHaveLength(50);
    expect(offered.more).toBe(20);
  });
});
