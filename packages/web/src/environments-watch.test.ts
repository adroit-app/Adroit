import { expect, it, vi } from "vitest";
import { watchEnvironments } from "./environments-watch.ts";

/** A machine's end of the stream: what it was asked, and what it tells. */
function machine() {
  const asked: unknown[] = [];
  const waiting: Array<(reply: unknown) => void> = [];
  const told: unknown[] = [];
  let open = true;
  return {
    asked,
    tell(reply: unknown) {
      const next = waiting.shift();
      if (next) next(reply);
      else told.push(reply);
    },
    isOpen: () => open,
    stream: {
      sendJson: async (request: unknown) => void asked.push(request),
      recvJson: <Reply>() =>
        told.length > 0
          ? Promise.resolve(told.shift() as Reply)
          : new Promise<Reply | undefined>((resolve) => {
              waiting.push((reply) => resolve(reply as Reply));
            }),
      close() {
        open = false;
        for (const next of waiting.splice(0)) next(undefined);
      },
    },
  };
}

const told = (...ids: string[]) => ({
  op: "environments",
  environments: ids.map((id) => ({ id, name: id })),
});

it("tells the environments now and each time they change", async () => {
  const { asked, tell, stream } = machine();
  const seen: string[][] = [];
  watchEnvironments(
    stream,
    (listed) => seen.push(listed.map((one) => one.id)),
    () => {},
  );
  tell(told("default"));
  tell(told("default", "work"));

  await vi.waitFor(() => expect(seen).toEqual([["default"], ["default", "work"]]));
  expect(asked).toEqual([{ op: "watch" }]);
});

it("says it tells no more when the machine ends the stream, as one without environments does", async () => {
  const { tell, isOpen, stream } = machine();
  const ended = vi.fn();
  watchEnvironments(stream, () => {}, ended);
  tell(undefined);

  await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
  expect(isOpen()).toBe(false);
});

it("tells nothing once closed", async () => {
  const { stream } = machine();
  const ended = vi.fn();
  const watch = watchEnvironments(stream, () => {}, ended);
  watch.close();
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(ended).not.toHaveBeenCalled();
});
