import { describe, expect, it } from "vitest";
import { askSettings, type SettingShown, settingValue } from "./settings.ts";

const number: SettingShown = { key: "every", title: "Seconds", type: "number", value: 5 };
const unit: SettingShown = {
  key: "unit",
  title: "Unit",
  type: "choice",
  of: ["GB", "GiB"],
  value: "GB",
};

describe("a setting's value as typed", () => {
  it("reads a number, and refuses what is none", () => {
    expect(settingValue(number, " 2.5 ")).toEqual({ value: 2.5 });
    expect(settingValue(number, "")).toEqual({ problem: "Seconds is a number" });
    expect(settingValue(number, "soon")).toEqual({ problem: "Seconds is a number" });
  });

  it("takes only one of a choice's choices", () => {
    expect(settingValue(unit, "GiB")).toEqual({ value: "GiB" });
    expect(settingValue(unit, "TB")).toEqual({ problem: "Unit is one of GB, GiB" });
  });

  it("reads a switch and a string as they are", () => {
    const on: SettingShown = { key: "on", title: "On", type: "boolean", value: false };
    const name: SettingShown = { key: "name", title: "Name", type: "string", value: "" };
    expect(settingValue(on, true)).toEqual({ value: true });
    expect(settingValue(name, " a ")).toEqual({ value: " a " });
  });
});

describe("asking the machine's settings", () => {
  it("is refused when the machine ends the stream without answering", async () => {
    let closed = false;
    const stream = {
      sendJson: async () => {},
      recvJson: async <Message>(): Promise<Message | undefined> => undefined,
      close: () => {
        closed = true;
      },
    };

    const reply = await askSettings(stream, { op: "list" });

    expect(reply.op).toBe("refused");
    expect(closed).toBe(true);
  });
});
