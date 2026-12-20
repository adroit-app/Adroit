// The browser's key and the machine it paired with, kept in localStorage so
// the page links again without pairing.

const KEY = "adroit-next.device";

/** A device paired with a machine. */
export interface Device {
  /** The device key's secret. */
  secret: Uint8Array;
  /** The fingerprint of the machine it paired with. */
  server: string;
  /**
   * Where that machine's server listens, when no machine served the page, as
   * in the iOS app; a served page links to the machine that served it.
   */
  address?: string;
}

/** Where the device is kept; `localStorage` is one. */
export interface DeviceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadDevice(storage: DeviceStorage): Device | undefined {
  const kept = storage.getItem(KEY);
  if (kept === null) return undefined;
  try {
    const { secret, server, address } = JSON.parse(kept) as {
      secret: string;
      server: string;
      address?: unknown;
    };
    return {
      secret: fromHex(secret),
      server,
      ...(typeof address === "string" ? { address } : {}),
    };
  } catch {
    return undefined;
  }
}

export function saveDevice(storage: DeviceStorage, device: Device): void {
  storage.setItem(
    KEY,
    JSON.stringify({
      secret: toHex(device.secret),
      server: device.server,
      address: device.address,
    }),
  );
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array {
  const pairs = hex.match(/../g) ?? [];
  return new Uint8Array(pairs.map((pair) => Number.parseInt(pair, 16)));
}

/** The code `hash`, a page address's fragment, gives to pair with, as `adroit-next open` writes it. */
export function pairingCode(hash: string): string | undefined {
  return /^#pair=(\d{6})$/.exec(hash)?.[1];
}

/** What a machine is told the device whose browser is `agent` is called. */
export function deviceCalled(agent: string): string {
  const on = [
    [/iPhone/, "iPhone"],
    [/iPad/, "iPad"],
    [/Android/, "Android"],
    [/Macintosh/, "macOS"],
    [/Windows/, "Windows"],
    [/Linux/, "Linux"],
  ] as const;
  const system = on.find(([told]) => told.test(agent))?.[1];
  // Each names those it descends from after itself; an app's own web view names none.
  const browsers = [
    [/Edg|EdgiOS/, "Edge"],
    [/Firefox|FxiOS/, "Firefox"],
    [/Chrome|CriOS/, "Chrome"],
    [/Safari/, "Safari"],
  ] as const;
  const browser = browsers.find(([told]) => told.test(agent))?.[1] ?? "Adroit";
  return system === undefined ? browser : `${browser} on ${system}`;
}
