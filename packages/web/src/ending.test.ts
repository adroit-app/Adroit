import { describe, expect, it } from "vitest";
import { type Ending, Endings } from "./ending.ts";

function setup(lost: string | undefined) {
  const done: string[] = [];
  let answer = () => {};
  const told = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const terminal: Ending = {
    key: "t1",
    area: "terminal",
    async end() {
      await told;
      if (lost === undefined) done.push("ended");
      return lost === undefined ? undefined : { title: "End zsh", lost, go: "End anyway" };
    },
    async force() {
      done.push("forced");
    },
  };
  let yes = () => {};
  const endings = new Endings(
    ({ lost }, agreed) => {
      done.push(`asked about ${lost}`);
      yes = agreed;
    },
    (error) => done.push(String(error)),
  );
  return { done, terminal, endings, answer, yes: () => yes() };
}

describe("ending a terminal or an editor by its key", () => {
  it("ends one with nothing running at the first press", async () => {
    const { done, terminal, endings, answer } = setup(undefined);
    const first = endings.press(terminal);
    const second = endings.press(terminal);
    answer();
    await Promise.all([first, second]);
    expect(done).toEqual(["ended"]);
  });

  it("asks about what runs, and ends it once told to", async () => {
    const { done, terminal, endings, answer, yes } = setup("make");
    answer();
    await endings.press(terminal);
    expect(done).toEqual(["asked about make"]);
    yes();
    expect(done).toEqual(["asked about make", "forced"]);
  });

  it("takes a second press made before the machine answered as the answer", async () => {
    const { done, terminal, endings, answer } = setup("make");
    const first = endings.press(terminal);
    await endings.press(terminal);
    answer();
    await first;
    expect(done).toEqual(["forced"]);
  });

  it("says why one could not be ended, and can be pressed again", async () => {
    const { done, endings } = setup(undefined);
    const refused: Ending = {
      key: "t1",
      area: "terminal",
      end: () => Promise.reject(new Error("out of reach")),
      force: async () => {},
    };
    await endings.press(refused);
    await endings.press(refused);
    expect(done).toEqual(["Error: out of reach", "Error: out of reach"]);
  });
});
