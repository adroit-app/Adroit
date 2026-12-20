import { describe, expect, it } from "vitest";
import { deviceCalled, loadDevice, pairingCode, saveDevice } from "./device.ts";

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

describe("deviceCalled", () => {
  it("names the browser and what it runs on, so several devices can be told apart", () => {
    const safari = "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0";
    for (const [agent, called] of [
      [
        `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari} Safari/605.1.15`,
        "Safari on macOS",
      ],
      [
        `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${safari} Mobile/15E148 Safari/604.1`,
        "Safari on iPhone",
      ],
      [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
        "Adroit on iPhone",
      ],
      [
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
        "Chrome on Linux",
      ],
      [
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
        "Edge on Windows",
      ],
      [
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0",
        "Firefox on Windows",
      ],
    ] as const)
      expect(deviceCalled(agent)).toBe(called);
  });
});
