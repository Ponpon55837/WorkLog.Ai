// A file's projects imported one after another, in any order and again, leave what one import of the file leaves. The
// projects' links go both ways, so whichever comes first lacks the other end until its project is here.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_IMPORT_STRATEGIES,
  type ProjectDataExport,
  type ProjectDataImportStrategy,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { importThrough, IMPORT_PATHS } from "../helpers/import-paths.js";
import { seedProjectDataWorld, type SeededProjectDataWorld } from "./project-data-world.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directory = makeTemporaryDirectory("wi-split-import-");
const stores: WorkIntelligenceStore[] = [];
let world: SeededProjectDataWorld;
let file: ProjectDataExport;

beforeAll(() => {
  world = seedProjectDataWorld(directory);
  file = world.store.exportProjectData(everyProject(world.store));
});
afterAll(() => {
  world.store.close();
  for (const store of stores) store.close();
  rmSync(directory, { recursive: true, force: true });
});

function empty(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

const total = (counts: Record<string, number | undefined>) =>
  Object.values(counts).reduce<number>((sum, count) => sum + (count ?? 0), 0);

/** Everything the store would hand on, whatever time it is exported at. */
function held(store: WorkIntelligenceStore) {
  const { scope, tables } = store.exportProjectData(everyProject(store));
  return { scope, tables };
}

const whole = (path: (typeof IMPORT_PATHS)[number], strategy: ProjectDataImportStrategy) => {
  const store = empty();
  importThrough(path, store, file, { strategy });
  return held(store);
};

const ORDERS = [
  ["A then B", [0, 1]],
  ["B then A", [1, 0]],
  ["A, B, A", [0, 1, 0]],
  ["B, A, B", [1, 0, 1]],
] as const;
const CASES = IMPORT_PATHS.flatMap((path) =>
  PROJECT_DATA_IMPORT_STRATEGIES.flatMap((strategy) =>
    ORDERS.map(([order, indexes]) => ({ path, strategy, order, indexes })),
  ),
);

describe("one file, its projects imported one by one", () => {
  it.each(CASES)("$order equals one import ($path, $strategy)", ({ path, strategy, indexes }) => {
    const store = empty();
    for (const index of indexes) {
      const result = importThrough(path, store, file, { strategy, projectId: world.projectIds[index] });
      expect(result.conflictDetails).toEqual([]);
    }
    expect(held(store)).toEqual(whole(path, strategy));
    expect(held(store).tables.session_links).toHaveLength(file.tables.session_links.length);
    for (const projectId of [...world.projectIds, undefined])
      expect(total(importThrough(path, store, file, { strategy, projectId }).additions)).toBe(0);
  });

  it("counts the links in the preview of the project that completes them, and none before", () => {
    const store = empty();
    const [alpha, beta] = world.projectIds;
    const inside = file.tables.session_links.filter((link) =>
      [link.session_id, link.related_session_id].every((id) => (world.sessionIds[0] as unknown[]).includes(id)),
    ).length;
    expect(store.previewProjectDataImport({ bundle: file, projectId: alpha }).additions.session_links).toBe(inside);
    store.importProjectData({ bundle: file, projectId: alpha });
    const rest = file.tables.session_links.length - inside;
    expect(store.previewProjectDataImport({ bundle: file, projectId: beta }).additions.session_links).toBe(rest);
    expect(rest).toBe(3);
  });

  it("does not bring a removed link back, unless its project was deleted here and is taken back", () => {
    // Deleting a project makes a backup first, so this one is a file.
    const folder = makeTemporaryDirectory("deletes-", directory);
    const store = new WorkIntelligenceStore(join(folder, "here.db"), {
      backup: { directory: join(folder, "backups") },
    });
    stores.push(store);
    store.importProjectData({ bundle: file });
    const [alpha] = world.projectIds;
    const [[, second], [, other]] = world.sessionIds;
    for (const projectId of world.projectIds) store.updateProject(projectId, { status: "tracked" });
    const unlinked = store.linkSessions(
      {
        sessionId: second,
        relatedSessionId: other,
        relation: "related",
        linked: false,
      },
      "agent",
    );
    expect(unlinked.outcome).toBe("session_link_updated");
    const removed = () =>
      store.databaseHandle
        .prepare(
          "SELECT removed_at IS NOT NULL AS removed FROM session_links WHERE session_id = ? AND related_session_id = ?",
        )
        .get(second, other);
    store.importProjectData({ bundle: file, projectId: alpha, strategy: "newer-wins" });
    expect(removed()).toEqual({ removed: 1 });
    store.deleteProject(alpha, "Fictional Alpha");
    expect(removed()).toBeUndefined();
    const refused = { bundle: file, projectId: alpha, strategy: "newer-wins" as const };
    store.importProjectData(refused);
    expect(removed()).toBeUndefined();
    const again = { ...refused, takeBack: [alpha] };
    // The preview says so.
    expect(store.previewProjectDataImport(again).additions.session_links).toBeGreaterThan(0);
    store.importProjectData(again);
    expect(removed()).toEqual({ removed: 0 });
  });
});

describe("a file of one project, with a link to a Session of another", () => {
  // Written by hand: an export carries a link only with both its Sessions.
  const withLink = (index: 0 | 1): ProjectDataExport => {
    const bundle = world.store.exportProjectData({ projectIds: [world.projectIds[index]] });
    const here = new Set(bundle.tables.sessions.map(({ id }) => id));
    const across = file.tables.session_links.filter(
      (link) => here.has(link.session_id ?? null) !== here.has(link.related_session_id ?? null),
    );
    return { ...bundle, tables: { ...bundle.tables, session_links: [...bundle.tables.session_links, ...across] } };
  };

  it.each([0, 1] as const)("is taken from either side once the other Session is here (project %i)", (index) => {
    const store = empty();
    expect(store.previewProjectDataImport({ bundle: withLink(index) }).conflicts.session_links).toBe(3);
    const second = index === 0 ? 1 : 0;
    store.importProjectData({ bundle: world.store.exportProjectData({ projectIds: [world.projectIds[second]] }) });
    const result = store.importProjectData({ bundle: withLink(index) });
    expect(result.conflictDetails).toEqual([]);
    expect(held(store).tables.session_links).toEqual(file.tables.session_links);
  });
});
