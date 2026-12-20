import { describe, expect, it } from "vitest";
import {
  extensionTitle,
  keptWhere,
  type NavParts,
  needsLink,
  settingsHref,
  settingsNav,
  settingsPlace,
} from "./settings-nav.ts";

const parts = (over: Partial<NavParts> = {}): NavParts => ({
  machine: "studio",
  shown: "general",
  extensions: [],
  details: true,
  ...over,
});

const labels = (nav: ReturnType<typeof settingsNav>) =>
  nav.groups.map((group) => [group.heading, group.entries.map((entry) => entry.label)]);

it("shows the window's machines and what Adroit is without a linked machine, and no other page", () => {
  expect(needsLink("machines")).toBe(false);
  expect(needsLink("about")).toBe(false);
  expect(needsLink("general")).toBe(true);
  expect(needsLink("agent:claude")).toBe(true);
});

describe("settingsPlace", () => {
  it("opens on the machine's General page when an address names no page", () => {
    expect(settingsPlace("#/settings")).toBe("general");
  });

  it("is the page an address names", () => {
    expect(settingsPlace("#/settings/general")).toBe("general");
    expect(settingsPlace("#/settings/agents")).toBe("agents");
    expect(settingsPlace("#/settings/appearance")).toBe("appearance");
    expect(settingsPlace("#/settings/window")).toBe("window");
    expect(settingsPlace("#/settings/machines")).toBe("machines");
    expect(settingsPlace("#/settings/console")).toBe("console");
    expect(settingsPlace("#/settings/editor")).toBe("editor");
    expect(settingsPlace("#/settings/details")).toBe("details");
    expect(settingsPlace("#/settings/keys")).toBe("keys");
    expect(settingsPlace("#/settings/about")).toBe("about");
    expect(settingsPlace("#/settings/extension/adroit.github")).toBe("extension:adroit.github");
  });

  it("is one agent's profile, its name read back from the address", () => {
    expect(settingsPlace("#/settings/agents/work%20claude")).toBe("agent:work claude");
  });

  it("takes the profiles' old address to the Agents page", () => {
    expect(settingsPlace("#/settings/profiles")).toBe("agents");
  });

  it("is nothing for an address that names no page of the settings", () => {
    expect(settingsPlace("#/settings/nowhere")).toBeUndefined();
    expect(settingsPlace("#/new")).toBeUndefined();
  });
});

describe("settingsHref", () => {
  it("is the address each page is read back from", () => {
    for (const place of [
      "general",
      "agents",
      "agent:work claude",
      "programs",
      "connections",
      "keys",
      "about",
      "extension:me.load",
    ] as const)
      expect(settingsPlace(settingsHref(place))).toBe(place);
  });
});

describe("settingsNav", () => {
  it("lists the machine's pages under its name, then the app's for every machine, About apart at the foot", () => {
    const nav = settingsNav(parts());

    expect(labels(nav)).toEqual([
      [
        "This machine: studio",
        ["General", "Agents", "Programs", "Accept connections", "Extensions"],
      ],
      [
        "All machines",
        [
          "Machines",
          "Appearance",
          "Window",
          "Console panel",
          "Editor",
          "Details panel",
          "Keys",
          "Removed",
        ],
      ],
    ]);
    expect(nav.foot.label).toBe("About");
  });

  it("says it is an environment's settings where the machine has several", () => {
    const nav = settingsNav(parts({ machine: "Work · studio", environment: true }));

    expect(nav.groups[0]?.heading).toBe("This environment: Work · studio");
  });

  it("lists the Details panel only while a page draws it", () => {
    const nav = settingsNav(parts({ details: false }));

    expect(nav.groups[1]?.entries.map((entry) => entry.place)).not.toContain("details");
  });

  it("gathers the machine's extensions under one entry, listed while it is open", () => {
    const extensions = [{ id: "adroit.usage-limits" }, { id: "me.load", name: "Load average" }];
    const closed = settingsNav(parts({ extensions }));
    const open = settingsNav(parts({ extensions, shown: "extension:me.load" }));

    expect(closed.groups[0]?.entries.at(-1)).toEqual({
      place: "extensions",
      label: "Extensions",
      icon: "puzzle",
    });
    expect(open.groups[0]?.entries.slice(-2)).toEqual([
      { place: "extension:adroit.usage-limits", label: "Usage limits", sub: true },
      { place: "extension:me.load", label: "Load average", sub: true },
    ]);
  });

  it("lists the app's own extensions with what holds for every machine, only in the app", () => {
    const places = (nav: ReturnType<typeof settingsNav>) =>
      nav.groups[1]?.entries.map((entry) => entry.place);

    expect(places(settingsNav(parts({})))).not.toContain("app-extensions");
    expect(
      places(
        settingsNav(parts({ appExtensions: [{ id: "adroit.helix" }], shown: "app-extensions" })),
      ),
    ).toEqual(expect.arrayContaining(["app-extensions", "app-extension:adroit.helix"]));
  });

  it("lists each agent's profile under Agents while the agents are shown, the default marked", () => {
    const profiles = { ids: ["claude", "work"], default: "work" };

    const shown = settingsNav(parts({ shown: "agent:claude", profiles }));
    const elsewhere = settingsNav(parts({ shown: "general", profiles }));

    expect(shown.groups[0]?.entries.slice(1, 4)).toEqual([
      { place: "agents", label: "Agents", icon: "message" },
      { place: "agent:claude", label: "claude", sub: true },
      { place: "agent:work", label: "work", sub: true, isDefault: true },
    ]);
    expect(elsewhere.groups[0]?.entries.map((entry) => entry.label)).toEqual([
      "General",
      "Agents",
      "Programs",
      "Accept connections",
      "Extensions",
    ]);
  });
});

describe("extensionTitle", () => {
  it("names an extension by the last part of its id, in words, or as its makers write it", () => {
    expect(extensionTitle("adroit.usage-limits")).toBe("Usage limits");
    expect(extensionTitle("adroit.github")).toBe("GitHub");
    expect(extensionTitle("me.my_tool")).toBe("My tool");
  });
});

describe("keptWhere", () => {
  it("says the machine's settings are kept in its settings file", () => {
    expect(keptWhere("general", "studio", "app")).toBe(
      "Kept in the settings file on studio, and taken at once.",
    );
    expect(keptWhere("agent:work", "studio", "app")).toMatch(/settings file on studio/);
    expect(keptWhere("extension:me.load", "studio", "app")).toMatch(/settings file on studio/);
    expect(keptWhere("programs", "studio", "app")).toMatch(/settings file on studio/);
  });

  it("says the app's settings are kept where the page is, for every machine", () => {
    expect(keptWhere("appearance", "studio", "app")).toBe(
      "Kept in this app for every machine, and taken at once.",
    );
    expect(keptWhere("keys", "studio", "browser")).toBe(
      "Kept in this browser for every machine, and taken at once.",
    );
  });

  it("says nothing on About and Accept connections, which keep no settings", () => {
    expect(keptWhere("about", "studio", "app")).toBeUndefined();
    expect(keptWhere("connections", "studio", "app")).toBeUndefined();
  });
});
