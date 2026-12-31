import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const LIMIT = 5;
const BASE = join("/", "fictional", "matching-projects");

function register(
  store: WorkIntelligenceStore,
  name: string,
  folder: string,
  status: "tracked" | "paused" | "ignored",
) {
  const project = store.addProject(name, join(BASE, folder));
  store.updateProject(project.id, { status });
  return project;
}

describe("matchingProjects", () => {
  it("lists tracked and paused projects by name, root and status only, never ignored or unregistered rows", () => {
    const store = new WorkIntelligenceStore(":memory:");
    try {
      const tracked = register(store, "Atlas", join("old", "atlas"), "tracked");
      const paused = register(store, "Atlas docs", join("archive", "Atlas"), "paused");
      register(store, "Atlas", join("old", "atlas-ignored"), "ignored");
      store.addProject("Atlas", join(BASE, "old", "atlas-pending"));

      expect(store.matchingProjects(join(BASE, "new", "atlas"))).toEqual({
        items: [
          { name: "Atlas", rootPath: tracked.rootPath, status: "tracked" },
          { name: "Atlas docs", rootPath: paused.rootPath, status: "paused" },
        ],
        total: 2,
      });
      expect(store.matchingProjects(join(BASE, "new", "unrelated"))).toEqual({ items: [], total: 0 });
    } finally {
      store.close();
    }
  });

  it("finds the project of a subfolder and never registers the asked root", () => {
    const store = new WorkIntelligenceStore(":memory:");
    try {
      const tracked = register(store, "Mono", "mono", "tracked");
      const subfolder = join(tracked.rootPath, "apps", "web");

      expect(store.matchingProjects(subfolder)).toEqual({
        items: [{ name: "Mono", rootPath: tracked.rootPath, status: "tracked" }],
        total: 1,
      });
      expect(store.getProjectByRootPath(subfolder)).toBeUndefined();
      expect(store.countProjects()).toBe(1);
    } finally {
      store.close();
    }
  });

  it.each([0, 1, LIMIT, LIMIT + 1, LIMIT + 3])("lists the first few and counts all of %i", (made) => {
    const store = new WorkIntelligenceStore(":memory:");
    try {
      for (let index = 0; index < made; index += 1) {
        register(store, `Synthetic ${index}`, join("many", `p${index}`), index % 2 ? "paused" : "tracked");
      }
      register(store, "Not asked", join("many", "ignored"), "ignored");
      const { items, total } = store.matchingProjects(join(BASE, "many"));
      expect(total).toBe(made);
      expect(items.map(({ name }) => name)).toEqual(
        Array.from({ length: Math.min(made, LIMIT) }, (_, index) => `Synthetic ${index}`),
      );
    } finally {
      store.close();
    }
  });
});
