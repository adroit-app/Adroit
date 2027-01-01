// The sessions the session list shows opened, with what hangs under them, by
// environment, kept by this browser or app so that the list opens again as it
// was.

import type { DeviceStorage } from "./device.ts";

const KEY = "adroit.list-opened";

function read(storage: DeviceStorage): Record<string, unknown> {
  try {
    const kept: unknown = JSON.parse(storage.getItem(KEY) ?? "{}");
    return typeof kept === "object" && kept !== null && !Array.isArray(kept)
      ? (kept as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** The codes of the sessions opened in the environment `environment`; none when nothing readable is kept. */
export function keptOpened(storage: DeviceStorage, environment: string): Set<string> {
  const kept = read(storage)[environment];
  return new Set(
    Array.isArray(kept) ? kept.filter((code): code is string => typeof code === "string") : [],
  );
}

export function keepOpened(
  storage: DeviceStorage,
  environment: string,
  opened: ReadonlySet<string>,
): void {
  const kept = read(storage);
  if (opened.size === 0) delete kept[environment];
  else kept[environment] = [...opened];
  storage.setItem(KEY, JSON.stringify(kept));
}
