import { expect, it } from "vitest";
import { relayReply } from "./relays.ts";

it("reads full reviewed words across Link chunks without normalizing whitespace", async () => {
  const body = "  Exact words 日本語\n<literal text>\tend  ";
  const proposer = { code: "abcd", session: "source", name: "Sender", cwd: "/work" };
  const proposal = {
    sequence: 1,
    id: "one",
    proposer,
    recipients: [{ ...proposer, code: "efgh", session: "target" }],
    body,
    at: 10,
    decision: { state: "pending" },
  };
  const encoded = new TextEncoder().encode(JSON.stringify({ op: "proposal", proposal }) + "\n");
  const cut = encoded.indexOf(0xe6) + 1;
  const cuts = [encoded.slice(0, cut), encoded.slice(cut, cut + 1), encoded.slice(cut + 1)];
  let closed = false;
  const reply = await relayReply(
    {
      sendJson: async () => {},
      finish() {},
      recv: async () => cuts.shift(),
      close() {
        closed = true;
      },
    },
    { op: "read", id: "one" },
  );
  expect(reply.op).toBe("proposal");
  if (reply.op === "proposal") expect(reply.proposal.body).toBe(body);
  expect(closed).toBe(true);
});
