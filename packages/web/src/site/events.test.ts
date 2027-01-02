import { expect, test } from "vitest";
import { EventReader } from "./events.ts";

test("events are read whole however their text is cut", () => {
  const text =
    "id: 7\r\nevent: tick\r\ndata: one\r\ndata: two\r\n\r\n: kept alive\n\ndata: three\n\n";
  const wanted = [
    { type: "tick", data: "one\ntwo", id: "7" },
    { type: "message", data: "three", id: "7" },
  ];
  expect(new EventReader().read(text)).toEqual(wanted);
  const reader = new EventReader();
  expect([...text].flatMap((one) => reader.read(one))).toEqual(wanted);
});

test("an event a lost connection left unfinished is no part of the next one's", () => {
  const reader = new EventReader();
  reader.read("id: 1\ndata: cut");
  reader.begin();
  expect(reader.read("data: whole\n\n")).toEqual([{ type: "message", data: "whole", id: "1" }]);
});

test("a site can ask how long to wait before connecting again", () => {
  const reader = new EventReader();
  reader.read("retry: 250\nretry: soon\n\n");
  expect(reader.retry).toBe(250);
});
