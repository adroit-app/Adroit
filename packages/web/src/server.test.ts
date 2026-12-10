import { expect, it } from "vitest";
import { restartServer, serverStanding } from "./server.ts";

it("offers a restart only for a server its service starts again", () => {
  expect(serverStanding({ op: "about", version: "0.4.0", service: true })).toEqual({
    label: "adroit-next 0.4.0",
    restart: true,
  });
  expect(serverStanding({ op: "about", version: "0.4.0", service: false })).toEqual({
    label: "adroit-next 0.4.0 (in a terminal)",
    restart: false,
  });
});

it("counts a link that ends before the answer as the restart under way", async () => {
  await expect(restartServer(async () => ({ op: "restarting" }))).resolves.toBeUndefined();
  await expect(
    restartServer(async () => {
      throw new Error("the link ended");
    }),
  ).resolves.toBeUndefined();
  await expect(restartServer(async () => ({ op: "refused", reason: "no service" }))).resolves.toBe(
    "no service",
  );
});
