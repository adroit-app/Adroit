import { expect, it } from "vitest";
import {
  restartAsked,
  restartServer,
  restartTerminalHost,
  restartTold,
  serverBehind,
  serverStanding,
} from "./server.ts";

it("names the program a server runs, and says when it runs in a terminal", () => {
  expect(serverStanding({ op: "about", version: "0.4.0", service: true })).toBe(
    "adroit-next 0.4.0",
  );
  expect(serverStanding({ op: "about", version: "0.4.0", service: false })).toBe(
    "adroit-next 0.4.0 (in a terminal)",
  );
});

it("takes a restart as under way only once the server says so", async () => {
  await expect(restartServer(async () => ({ op: "restarting" }))).resolves.toBeUndefined();
  await expect(restartServer(async () => ({ op: "refused", reason: "busy" }))).resolves.toBe(
    "busy",
  );
  await expect(
    restartServer(async () => {
      throw new Error("the link ended");
    }),
  ).resolves.toBe("the link ended");
});

it("takes the terminal host as restarted once the server says so", async () => {
  await expect(
    restartTerminalHost(async () => ({ op: "terminal_host_restarted" })),
  ).resolves.toBeUndefined();
  await expect(
    restartTerminalHost(async () => ({ op: "refused", reason: "did not stop in time" })),
  ).resolves.toBe("did not stop in time");
  await expect(
    restartTerminalHost(async () => {
      throw new Error("the link ended");
    }),
  ).resolves.toBe("the link ended");
});

it("asks before a restart, saying what goes on and what ends", () => {
  expect(restartAsked("server", "linux")).toEqual({
    title: "Restart the server of linux",
    body: "It starts again on the program installed now. Sessions and terminals go on, and windows link again.",
    go: "Restart",
    risk: "caution",
  });
  expect(restartAsked("terminal_host", "linux")).toEqual({
    title: "Restart the terminal host of linux",
    body: "Every terminal there ends, with what runs in it. Sessions go on.",
    go: "Restart",
    risk: "danger",
  });
});

it("says whether the machine restarted what it was asked to, and why not", () => {
  expect(restartTold("server", "linux", "busy")).toBe(
    "The server of linux was not restarted: busy",
  );
  expect(restartTold("terminal_host", "linux")).toBe("The terminal host of linux restarted");
  expect(restartTold("terminal_host", "linux", "it is not linked")).toBe(
    "The terminal host of linux was not restarted: it is not linked",
  );
});

it("says no result of a server still restarting", () => {
  expect(restartTold("server", "linux")).toBeUndefined();
});

it("tells a window its machine's server is older only when both builds are stamped", () => {
  const about = (built?: number) => ({
    op: "about" as const,
    version: "0.0.0",
    service: true,
    ...(built === undefined ? {} : { built }),
  });
  expect(serverBehind(2000, about(1000), "studio")).toBe(
    "The server of studio runs an older build than this window. Restart it to run the one installed now.",
  );
  expect(serverBehind(2000, about(2000), "studio")).toBeUndefined();
  expect(serverBehind(2000, about(3000), "studio")).toBeUndefined();
  expect(serverBehind(2000, about(), "studio")).toBeUndefined();
  expect(serverBehind(undefined, about(1000), "studio")).toBeUndefined();
});
