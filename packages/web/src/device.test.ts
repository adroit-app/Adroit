import { describe, expect, it } from "vitest";
import { loadDevice, pairingCode, saveDevice } from "./device.ts";

class MemoryStorage {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

describe("the device kept in the browser", () => {
  it("is nothing until one is saved", () => {
    expect(loadDevice(new MemoryStorage())).toBeUndefined();
  });

  it("comes back as it was saved: its key and the machine it paired with", () => {
    const storage = new MemoryStorage();
    const device = { secret: new Uint8Array([0, 1, 254, 255]), server: "SHA256:abc" };

    saveDevice(storage, device);

    expect(loadDevice(storage)).toEqual(device);
  });

  it("is nothing when what is kept does not read", () => {
    const storage = new MemoryStorage();
    storage.setItem("adroit-next.device", "{");

    expect(loadDevice(storage)).toBeUndefined();
  });
});

describe("pairingCode", () => {
  it("is the code the page's address gives to pair with", () => {
    expect(pairingCode("#pair=123456")).toBe("123456");
  });

  it("is nothing for any other address", () => {
    expect(pairingCode("")).toBeUndefined();
    expect(pairingCode("#/session/s1")).toBeUndefined();
    expect(pairingCode("#pair=12345")).toBeUndefined();
    expect(pairingCode("#pair=1234567")).toBeUndefined();
    expect(pairingCode("#pair=12a456")).toBeUndefined();
  });
});

describe("a device paired from a page no machine served", () => {
  it("keeps the address of the machine it paired with", () => {
    const storage = new MemoryStorage();
    const device = {
      secret: new Uint8Array([1, 2]),
      server: "abc",
      address: "wss://mac.example.ts.net",
    };
    saveDevice(storage, device);
    expect(loadDevice(storage)).toEqual(device);
  });
});
