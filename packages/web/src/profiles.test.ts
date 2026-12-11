import { describe, expect, it } from "vitest";
import { type MachineProfile, profileDefinition, profileFields, signInLabel } from "./profiles.ts";

const work: MachineProfile = {
  id: "work",
  revision: "selected",
  definition: {
    adapter: "claude",
    home: "~/accounts/work",
    program: "/program with spaces",
    model: "chosen-model",
    permission_mode: "plan",
    args: ["one value", "$HOME; literal", ""],
    future: { kept: true },
  },
};
describe("profile form values", () => {
  it("edits Pi and OpenCode as managed native profiles", () => {
    for (const adapter of ["pi", "opencode"]) {
      const profile: MachineProfile = {
        id: "work",
        revision: "selected",
        definition: {
          adapter,
          program: "/native program",
          args: ["one value", "$HOME; literal"],
        },
      };
      const fields = profileFields(profile);
      expect(fields.kind).toBe(adapter);
      expect(profileDefinition(fields, profile.definition)).toMatchObject({
        definition: profile.definition,
      });
    }
  });
  it("keeps machine paths, literal argument boundaries and fields owned by a newer server", () => {
    const fields = profileFields(work);
    expect(fields.name).toBe("work");
    expect(fields.home).toBe("~/accounts/work");
    expect(JSON.parse(fields.args)).toEqual(["one value", "$HOME; literal", ""]);
    const result = profileDefinition({ ...fields, model: "changed-model" }, work.definition);
    expect(result).toEqual({ definition: { ...work.definition, model: "changed-model" } });
  });
  it("refuses malformed or unrepresentable argument arrays without rewriting the text", () => {
    for (const args of ['["unfinished"', '"not an array"', "[1]", '["bad\\u0000value"]']) {
      const fields = { ...profileFields(), name: "work", args };
      expect(profileDefinition(fields)).toHaveProperty("problem");
      expect(fields.args).toBe(args);
    }
  });
  it("requires a custom command and its SDK revision and keeps each argument verbatim", () => {
    const fields = {
      ...profileFields(),
      name: "custom",
      kind: "command" as const,
      command: JSON.stringify(["program with spaces", "$HOME; literal", ""]),
      sdk: "5.6.1",
    };
    expect(profileDefinition(fields)).toEqual({
      definition: { command: ["program with spaces", "$HOME; literal", ""], acp_sdk: "5.6.1" },
    });
    expect(profileDefinition({ ...fields, command: "[]" })).toHaveProperty("problem");
    expect(profileDefinition({ ...fields, sdk: "" })).toHaveProperty("problem");
  });
  it("does not carry another provider's native configuration into a changed kind", () => {
    const base = { ...work.definition };
    delete base.future;
    const result = profileDefinition(
      {
        ...profileFields(),
        name: "work",
        kind: "command",
        command: '["other-program"]',
        sdk: "future",
      },
      base,
    );
    expect(result).toEqual({ definition: { command: ["other-program"], acp_sdk: "future" } });
    expect(
      profileDefinition({ ...profileFields(work), kind: "codex" }, work.definition),
    ).toHaveProperty("problem");
  });
  it("does not guess a future profile's editable shape", () => {
    const fields = profileFields({
      id: "future",
      revision: "future",
      definition: { adapter: "future-native", opaque: { value: 17 } },
    });
    expect(fields.kind).toBe("unsupported");
    expect(profileDefinition(fields)).toHaveProperty("problem");
  });
});
it("shows configured sign-in state while keeping unreadable state distinct from signed out", () => {
  expect(signInLabel("signed_in")).toBe("Signed in");
  expect(signInLabel("signed_out")).toBe("Signed out");
  expect(signInLabel("unknown")).toBe("Unknown");
  expect(signInLabel({ future: true })).toBe("Unknown");
});
