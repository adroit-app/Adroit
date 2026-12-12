import type { SettingPick } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { resumeValues } from "./resume-picks.ts";

const pick = (configId: string, current: string, values: string[]): SettingPick => ({
  category: configId,
  label: configId,
  value: current,
  option: {
    configId,
    current,
    choices: values.map((value) => ({ value, name: value, description: null, group: null })),
  },
});

describe("the settings a stopped session continues with", () => {
  const picks = [pick("mode", "auto", ["auto", "plan"]), pick("model", "opus", ["opus", "sonnet"])];

  // A new agent starts from its own defaults, not from what the last one was
  // changed to, so what the card shows is sent whether changed or not.
  it("are every one the card shows, as chosen or as it ran", () => {
    expect(resumeValues(picks, new Map())).toEqual([
      { configId: "mode", type: "id", value: "auto" },
      { configId: "model", type: "id", value: "opus" },
    ]);
    expect(resumeValues(picks, new Map([["model", "sonnet"]]))).toEqual([
      { configId: "mode", type: "id", value: "auto" },
      { configId: "model", type: "id", value: "sonnet" },
    ]);
  });

  it("leave out a choice the agent no longer offers", () => {
    const ran = resumeValues(picks, new Map());
    expect(resumeValues(picks, new Map([["model", "haiku"]]))).toEqual(ran);
    expect(resumeValues(picks, new Map([["effort", "high"]]))).toEqual(ran);
  });

  it("follow the order the agent gave its options in", () => {
    const chosen = new Map([
      ["model", "sonnet"],
      ["mode", "plan"],
    ]);
    expect(resumeValues(picks, chosen).map((one) => one.configId)).toEqual(["mode", "model"]);
  });
});
