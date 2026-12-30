import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProjectDataExport, ProjectDataImportResult, ProjectDataRow } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { seedProjectDataWorld } from "./project-data-world.js";
import { everyProject } from "../helpers/every-project.js";

// #659: two stored texts of a Knowledge page's sections are the same page when its readers see the same sections,
// whatever the order of their keys. Synthetic data only.

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-sections-spelling-"));
const stores: WorkIntelligenceStore[] = [];
let world: ProjectDataExport;
let session: string;

type Order = "stored" | "reversed";

/** One section, its keys in the order a page is written in or the other way round. */
function sections(order: Order): string {
  const section = { heading: "Gate", content: "The gate swings.", sourceSessionIds: [session] };
  return JSON.stringify([order === "stored" ? section : Object.fromEntries(Object.entries(section).reverse())]);
}

function withSections(order: Order): ProjectDataExport {
  const bundle = structuredClone(world);
  for (const table of ["knowledge_pages", "knowledge_page_versions"] as const)
    for (const row of bundle.tables[table] as ProjectDataRow[]) row.sections_json = sections(order);
  return bundle;
}

function open(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

const database = (store: WorkIntelligenceStore): DatabaseSync => (store as unknown as { db: DatabaseSync }).db;

const changed = (result: ProjectDataImportResult): string[] =>
  [result.additions, result.updates, result.conflicts].flatMap((counts) =>
    Object.entries(counts).flatMap(([table, count]) => (Number(count) > 0 ? [table] : [])),
  );

beforeAll(() => {
  const { store, sessionIds } = seedProjectDataWorld(directory);
  stores.push(store);
  session = sessionIds[0][0]!;
  world = store.exportProjectData(everyProject(store));
});

afterAll(() => {
  for (const store of stores) store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe.each(IMPORT_PATHS)("sections in another key order (%s)", (path: ImportPath) => {
  it("are the rows the database already holds", () => {
    const store = open();
    importThrough(path, store, withSections("stored"));
    expect(changed(importThrough(path, store, withSections("reversed")))).toEqual([]);
  });

  // The version a page shows is found by what both say.
  it.each([
    ["stored", "reversed"],
    ["reversed", "stored"],
  ] as const)("are one version body: held %s, imported %s", (held, imported) => {
    const store = open();
    importThrough(path, store, withSections(held));
    const file = withSections(imported);
    const version = file.tables.knowledge_page_versions[0]!;
    const text = (order: Order) => sections(order).replace("swings", "sticks");
    file.tables.knowledge_page_versions = [
      {
        ...version,
        id: "page-version-from-another-computer",
        idempotency_key: null,
        created_at: "2099-01-01T00:00:00.000Z",
        sections_json: text(held),
      },
    ];
    const page = file.tables.knowledge_pages.find((row) => row.id === version.page_id)!;
    page.sections_json = text(imported);
    page.updated_at = "2099-01-01T00:00:00.000Z";
    const result = importThrough(path, store, file, { strategy: "newer-wins" });
    expect(result.conflictDetails.filter(({ table }) => table === "knowledge_pages")).toEqual([]);
    const shown = database(store).prepare("SELECT sections_json FROM knowledge_pages WHERE id = ?").get(page.id!);
    expect(shown).toEqual({ sections_json: text(imported) });
  });
});

it.each(["sections", "upsertSections"] as const)(
  "replays a save of %s whose stored sections are in another key order",
  (given) => {
    const root = mkdtempSync(join(directory, "replay-"));
    const store = open();
    const project = store.addProject("Fictional orchard", root);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "one",
      title: "One",
      summary: "One.",
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected the Session");
    const section = { heading: "Gate", content: "The gate swings.", sourceSessionIds: [finalized.session.id] };
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
    const whole = { projectRoot: root, slug: "architecture", idempotencyKey: "page-one", sections: [section] };
    expect(store.saveKnowledgePage(whole).outcome).toBe("knowledge_page_saved");
    let save: Parameters<typeof store.saveKnowledgePage>[0] = whole;
    if (given === "upsertSections") {
      const read = store.getKnowledgePageContext({ projectRoot: root, slug: "architecture" });
      if (read.outcome !== "knowledge_page_context") throw new Error("Expected the page");
      save = {
        projectRoot: root,
        slug: "architecture",
        idempotencyKey: "page-two",
        reviewToken: read.reviewToken,
        upsertSections: [section],
      };
      expect(store.saveKnowledgePage(save).outcome).toBe("knowledge_page_saved");
    }
    for (const table of ["knowledge_pages", "knowledge_page_versions"])
      database(store)
        .prepare(`UPDATE ${table} SET sections_json = ?`)
        .run(JSON.stringify([Object.fromEntries(Object.entries(section).reverse())]));
    expect(store.saveKnowledgePage(save)).toMatchObject({ outcome: "knowledge_page_saved", duplicate: true });
  },
);
