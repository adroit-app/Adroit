import { describe, expect, it } from "vitest";
import type { ProfilesReply, ProfilesRequest } from "./profiles.ts";
import { profileSignIn } from "./sign-in.ts";
import type { Terminal } from "./terminals.ts";

const terminal = { id: "t1" } as Terminal;

/** A machine with the profile `work`, answering account requests with `answers`. */
function machine(answers: { status?: ProfilesReply; login?: ProfilesReply }) {
  const asked: ProfilesRequest[] = [];
  const ask = async (request: ProfilesRequest): Promise<ProfilesReply> => {
    asked.push(request);
    if (request.op === "list")
      return {
        op: "listed",
        catalog: {
          revision: "c",
          default_profile: null,
          profiles: [
            { id: "work", label: "Work", definition: {}, revision: "r1" },
            { id: "home", label: "Home", definition: {}, revision: "r1" },
          ],
        },
      };
    const answer = request.op === "status" ? answers.status : answers.login;
    return answer ?? { op: "refused", reason: "not offered" };
  };
  return { ask, asked };
}

describe("signing in from a conversation", () => {
  it("opens the sign-in of the agent's profile in a terminal", async () => {
    const { ask, asked } = machine({ login: { op: "login", terminal } });
    const shown: Terminal[] = [];
    const signIn = profileSignIn(
      ask,
      () => "work",
      async (one) => {
        shown.push(one);
      },
      () => {},
    );

    await signIn.open();
    expect(shown).toEqual([terminal]);
    expect(asked).toContainEqual(
      expect.objectContaining({ op: "login", profile: "work", revision: "r1" }),
    );
  });

  it("says why no terminal opened, and opens none", async () => {
    const shown: Terminal[] = [];
    const failures: unknown[] = [];
    const open = (agent: string) =>
      profileSignIn(
        machine({}).ask,
        () => agent,
        async (one) => {
          shown.push(one);
        },
        (reason) => failures.push(reason),
      ).open();

    await expect(open("work")).rejects.toThrow("not offered");
    await expect(open("gone")).rejects.toThrow("no profile gone");
    expect(failures).toHaveLength(2);
    expect(shown).toEqual([]);
  });

  it("goes on only when the account is no longer signed out", async () => {
    const after = (status: unknown) =>
      profileSignIn(
        machine({ status: { op: "status", profile: "work", status } }).ask,
        () => "work",
        async () => {},
        () => {},
      );

    await expect(after("signedOut").auth.authenticate("terminal")).rejects.toThrow("signed out");
    await expect(after("signedIn").auth.authenticate("terminal")).resolves.toBeUndefined();
    expect(await after("signedIn").signedIn()).toBe(true);
    expect(await after("unknown").signedIn()).toBe(false);
  });

  it("signs a session in to no other account than it runs with", async () => {
    const { ask, asked } = machine({
      login: { op: "login", terminal },
      status: { op: "status", profile: "work", status: "signedIn" },
    });
    const running = (revision: string) =>
      profileSignIn(
        ask,
        () => "work",
        async () => {},
        () => {},
        () => revision,
      );

    await expect(running("r0").open()).rejects.toThrow("changed since this session started");
    await expect(running("r0").auth.authenticate("terminal")).rejects.toThrow("changed");
    expect(await running("r0").signedIn()).toBe(false);
    expect(asked.every((request) => request.op === "list")).toBe(true);

    expect(await running("r1").signedIn()).toBe(true);
  });

  it("says once its terminal is over whether the account is signed in", async () => {
    const ending = async (status: string) => {
      let over = () => {};
      const signIn = profileSignIn(
        machine({
          login: { op: "login", terminal },
          status: { op: "status", profile: "work", status },
        }).ask,
        () => "work",
        () =>
          new Promise((resolve) => {
            over = resolve;
          }),
        () => {},
      );
      const { readable, signedIn } = await signIn.open();
      over();
      return { readable, signedIn: await signedIn };
    };

    expect(await ending("signedIn")).toEqual({ readable: true, signedIn: true });
    expect(await ending("signedOut")).toEqual({ readable: true, signedIn: false });
    expect(await ending("unknown")).toEqual({ readable: false, signedIn: false });
  });

  it("shows the terminal still open again rather than opening another", async () => {
    const { ask, asked } = machine({ login: { op: "login", terminal } });
    const ends: (() => void)[] = [];
    const signIn = profileSignIn(
      ask,
      () => "work",
      () => new Promise((resolve) => ends.push(resolve)),
      () => {},
    );
    const logins = () => asked.filter((request) => request.op === "login").length;

    const [{ signedIn }] = await Promise.all([signIn.open(), signIn.open()]);
    expect(ends).toHaveLength(2);
    expect(logins()).toBe(1);

    ends[0]?.();
    await signedIn;
    await signIn.open();
    expect(logins()).toBe(2);
  });

  it("keeps to the account its terminal was opened for when another is chosen since", async () => {
    const { ask, asked } = machine({
      login: { op: "login", terminal },
      status: { op: "status", profile: "work", status: "signedIn" },
    });
    let agent = "work";
    const ends: (() => void)[] = [];
    const signIn = profileSignIn(
      ask,
      () => agent,
      () => new Promise((resolve) => ends.push(resolve)),
      () => {},
    );
    const { signedIn } = await signIn.open();
    agent = "home";
    ends[0]?.();
    await signedIn;
    expect(asked.at(-1)).toMatchObject({ op: "status", profile: "work" });

    agent = "work";
    await signIn.open();
    agent = "home";
    await signIn.open();
    expect(asked.filter((request) => request.op === "login").map((one) => one.profile)).toEqual([
      "work",
      "work",
      "home",
    ]);
  });

  it("does not take one account's sign-in for that of another chosen meanwhile", async () => {
    let agent = "work";
    const signIn = profileSignIn(
      machine({ status: { op: "status", profile: "work", status: "signedIn" } }).ask,
      () => agent,
      async () => {},
      () => {},
    );
    const asked = signIn.signedIn();
    agent = "home";
    expect(await asked).toBe(false);
  });

  it("goes on for an agent whose sign-in the machine cannot read, as only trying tells", async () => {
    const signIn = profileSignIn(
      machine({}).ask,
      () => "work",
      async () => {},
      () => {},
    );

    await expect(signIn.auth.authenticate("terminal")).resolves.toBeUndefined();
    expect(await signIn.signedIn()).toBe(false);
  });
});
