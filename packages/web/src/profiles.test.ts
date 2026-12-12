import { describe, expect, it } from "vitest";
import {
  AGENT_KINDS,
  type MachineProfile,
  profileDefinition,
  profileFields,
  signInLabel,
} from "./profiles.ts";

const work: MachineProfile = {
  id: "work",
  label: "Work",
  revision: "selected",
  definition: {
    id: "work",
    name: "Work",
    kind: "claude",
    configDir: "/accounts/work",
    program: "/program with spaces",
    args: ["one value", "$HOME; literal", ""],
    env: { ACCOUNT: "work" },
    defaults: { mode: "plan" },
    future: { kept: true },
  },
};

describe("profile form values", () => {
  it("edit every kind of agent adroit-chat runs as it describes the agent", () => {
    for (const { kind } of AGENT_KINDS) {
      const definition: Record<string, unknown> =
        kind === "acp"
          ? { id: "one", kind, command: ["tool", "--acp"] }
          : kind === "pi"
            ? { id: "one", kind, model: "provider/model" }
            : { id: "one", kind, program: "/native program" };
      const profile: MachineProfile = { id: "one", label: kind, revision: "r", definition };

      const fields = profileFields(profile);

      expect(fields.kind).toBe(kind);
      expect(profileDefinition(fields, definition)).toEqual({ definition });
    }
  });

  it("keeps machine paths, literal argument boundaries and fields owned by a newer server", () => {
    const fields = profileFields(work);
    expect(fields.id).toBe("work");
    expect(fields.folder).toBe("/accounts/work");
    expect(JSON.parse(fields.args)).toEqual(["one value", "$HOME; literal", ""]);

    const result = profileDefinition(
      { ...fields, folder: "/accounts/changed", defaults: '{"mode": "default"}' },
      work.definition,
    );

    expect(result).toEqual({
      definition: {
        ...work.definition,
        configDir: "/accounts/changed",
        defaults: { mode: "default" },
      },
    });
  });

  it("leaves out what is left empty, so the kind's own value holds", () => {
    const fields = { ...profileFields(), id: "plain", kind: "codex" as const };

    expect(profileDefinition(fields)).toEqual({ definition: { kind: "codex" } });
  });

  it("refuses malformed or unrepresentable arrays and tables without rewriting the text", () => {
    for (const args of ['["unfinished"', '"not an array"', "[1]", '["bad\\u0000value"]']) {
      const fields = { ...profileFields(), id: "work", args };
      expect(profileDefinition(fields)).toHaveProperty("problem");
      expect(fields.args).toBe(args);
    }
    for (const env of ["[]", '{"A": 1}', '{"A": "bad\\u0000value"}', "{"]) {
      expect(profileDefinition({ ...profileFields(), id: "work", env })).toHaveProperty("problem");
    }
  });

  it("refuses an id the machine could not name the agent by", () => {
    for (const id of ["", "has space", "slash/ed"]) {
      expect(profileDefinition({ ...profileFields(), id })).toHaveProperty("problem");
    }
  });

  it("requires a custom command and keeps each argument verbatim", () => {
    const fields = {
      ...profileFields(),
      id: "custom",
      kind: "acp" as const,
      command: JSON.stringify(["program with spaces", "$HOME; literal", ""]),
    };
    expect(profileDefinition(fields)).toEqual({
      definition: { kind: "acp", command: ["program with spaces", "$HOME; literal", ""] },
    });
    expect(profileDefinition({ ...fields, command: "[]" })).toHaveProperty("problem");
  });

  it("requires Pi's model, and an account folder that is absolute", () => {
    const pi = { ...profileFields(), id: "pi", kind: "pi" as const };
    expect(profileDefinition(pi)).toHaveProperty("problem");
    expect(profileDefinition({ ...profileFields(work), folder: "~/work" })).toHaveProperty(
      "problem",
    );
  });

  it("does not carry another kind's configuration into a changed kind", () => {
    const base = { ...work.definition };
    delete base.future;
    const result = profileDefinition(
      { ...profileFields(work), kind: "acp", command: '["other-program"]' },
      base,
    );
    expect(result).toEqual({
      definition: {
        name: "Work",
        kind: "acp",
        command: ["other-program"],
        env: { ACCOUNT: "work" },
        defaults: { mode: "plan" },
      },
    });
    expect(
      profileDefinition({ ...profileFields(work), kind: "codex" }, work.definition),
    ).toHaveProperty("problem");
  });

  it("does not guess a future profile's editable shape", () => {
    const fields = profileFields({
      id: "future",
      label: "future",
      revision: "future",
      definition: { id: "future", kind: "future-native", opaque: { value: 17 } },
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
