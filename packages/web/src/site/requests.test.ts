import { expect, test } from "vitest";
import { Channel } from "./requests.ts";

const request: Parameters<Channel["ask"]>[0] = {
  method: "GET",
  url: "http://localhost/",
  headers: [],
  reach: "script",
};

test.each(["over", "retired"])(
  "what is under way ends once nobody answers it any more: %s",
  async (how) => {
    const { port1, port2 } = new MessageChannel();
    const channel = new Channel(port1);
    const waiting = channel.ask(request);
    const answered = channel.ask(request);
    port2.postMessage({ kind: "head", id: 2, status: 200, headers: [] });
    const { body, ended } = await answered;
    if (how === "over") port2.postMessage({ kind: "over" });
    else channel.end("another takes its place");
    await expect(waiting).rejects.toThrow();
    await expect(new Response(body).text()).rejects.toThrow();
    await ended;
    port1.close();
  },
);

test("nothing is asked where nobody answers any more", async () => {
  const { port1, port2 } = new MessageChannel();
  const channel = new Channel(port1);
  const waiting = channel.ask(request);
  port2.postMessage({ kind: "over" });
  await expect(waiting).rejects.toThrow();
  expect(channel.over).toBe(true);
  await expect(channel.ask(request)).rejects.toThrow();
  port1.close();
});
