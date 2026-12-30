import { describe, expect, it } from "vitest";
import { manageEntries, projectsTabOf, systemSectionOf, type ManageEntry } from "../../../apps/web/src/utils/manage.js";

type Address = { name: string; params?: { tab?: string }; query?: Record<string, string> };

/** The section the page reads back from an entry's address. */
function opened(entry: ManageEntry): string {
  const to = entry.to as Address;
  if (to.name === "projects") return projectsTabOf(to.params?.tab);
  return to.name === "usage" ? "usage" : systemSectionOf(to.query ?? {});
}

describe("management pages", () => {
  it("leads each entry to the section it names", () => {
    expect(manageEntries.map(opened)).toEqual(manageEntries.map((entry) => entry.key));
    expect(new Set(manageEntries.map((entry) => entry.key)).size).toBe(manageEntries.length);
  });

  it("reads an unknown address as the list of projects, or the status page", () => {
    expect([projectsTabOf("nothing"), projectsTabOf(undefined)]).toEqual(["registry", "registry"]);
    expect(systemSectionOf({ section: "nothing" })).toBe("status");
    expect(systemSectionOf({ readsAgent: "codex" })).toBe("reads");
  });
});
