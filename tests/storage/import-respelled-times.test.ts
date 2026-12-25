import { Buffer } from "node:buffer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { readProjectDataImportBytes, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { STORED_TIME_HASHES } from "../../packages/storage/src/stored-time-hashes.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";

const ROOT = resolve("/wi-fixture/import-respelled-times");
const COVERED_THROUGH = "2031-03-01T05:00:00.000Z";
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

function open(): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
}

function dropTriggers(db: DatabaseSync, table: string): void {
  const triggers = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?")
    .all(table) as Array<{ name: string }>;
  for (const { name } of triggers) db.exec(`DROP TRIGGER "${name}"`);
}

function finalize(store: WorkIntelligenceStore, key: string, completedAt: string, file = `src/${key}.ts`): string {
  const finalized = store.finalizeSession({
    projectRoot: ROOT,
    idempotencyKey: key,
    title: `Synthetic ${key}`,
    summary: "Synthetic.",
    completedAt,
    changedFiles: [file],
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [{ text: "Synthetic autonomous decision", origin: "agent_autonomous" }],
      verification: [],
      nextSteps: ["Synthetic open item"],
    },
  });
  if (finalized.outcome !== "finalized") throw new Error("Expected a Session.");
  return finalized.session.id;
}

/** A tracked project whose page, covered through 05:00Z, cites one Session and has an update requested. */
function projectWithPage() {
  const { store, db } = open();
  const project = store.addProject("Synthetic", ROOT);
  store.updateProject(project.id, { status: "tracked" });
  const sessionId = finalize(store, "cited", "2031-03-01T00:00:00.000Z");
  store.requestKnowledgePageUpdate({ projectRoot: ROOT, slug: "architecture" });
  const read = store.getKnowledgePageContext({ projectRoot: ROOT, slug: "architecture" }) as { reviewToken: string };
  store.saveKnowledgePage({
    projectRoot: ROOT,
    slug: "architecture",
    idempotencyKey: "page",
    reviewToken: read.reviewToken,
    sections: [{ heading: "Lamp", content: "The lamp turns.", sourceSessionIds: [sessionId] }],
  });
  db.prepare("UPDATE knowledge_pages SET sourced_through = ?, covered_through_completed_at = ?").run(
    COVERED_THROUGH,
    COVERED_THROUGH,
  );
  store.requestKnowledgePageUpdate({ projectRoot: ROOT, slug: "architecture" });
  return { store, db, projectId: project.id, sessionId };
}

function pageItem(store: WorkIntelligenceStore) {
  const attention = store.getAttention();
  if (attention.outcome !== "attention") throw new Error("Expected Attention.");
  return attention.items.find((item) => item.kind === "knowledge_page");
}

function hidePageItem(store: WorkIntelligenceStore, projectId: string): void {
  const item = pageItem(store);
  if (!item) throw new Error("Expected the page's item.");
  const hidden = store.updateAttentionPreference({
    projectId,
    kind: "knowledge_page",
    sourceId: item.sourceId,
    sourceRevision: item.sourceRevision,
    expectedRevision: item.preference?.revision ?? 0,
    action: "hide",
  });
  if (hidden.outcome !== "attention_preference") throw new Error("Expected the item hidden.");
}

/** A file from another store at the same root: one new Session, its completion time spelled as given. */
function fileWithSession(spelling: string, instant: string, file?: string): ProjectDataExport {
  const { store, db } = open();
  const project = store.addProject("Synthetic", ROOT);
  store.updateProject(project.id, { status: "tracked" });
  const sessionId = finalize(store, "arrived", instant, file);
  dropTriggers(db, "sessions");
  db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(spelling, sessionId);
  return JSON.parse(JSON.stringify(store.exportProjectData({ type: "all" }))) as ProjectDataExport;
}

function streamed(bundle: ProjectDataExport) {
  const directory = mkdtempSync(join(tmpdir(), "wi-respelled-times-"));
  directories.push(directory);
  return readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle })), {
    envelope: "request",
    spillPath: join(directory, "import.spill"),
  });
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("the import never carries a hash the target already held (#659 red team mfix M-a)", () => {
  // The new Session completes after the page's coverage. Spelled -08:00 its text sorts before the coverage's, so with
  // the file's spelling back the page looks unchanged: a carry of the target's own hash would keep the item hidden.
  it.each(
    IMPORT_PATHS.flatMap((path) =>
      ["2031-03-01T09:00:00.000Z", "2031-03-01T01:00:00-08:00", "2031-03-01T17:00:00+08:00"].map(
        (spelling) => [path, spelling] as const,
      ),
    ),
  )("shows a hidden item again when the file brings a later Session (%s, %s)", (path, spelling) => {
    const target = projectWithPage();
    hidePageItem(target.store, target.projectId);
    expect(pageItem(target.store)).toBeUndefined();
    // Of the cited Session's file, so the arrival is about the page.
    const file = fileWithSession(spelling, "2031-03-01T09:00:00.000Z", "src/cited.ts");
    expect(importThrough(path, target.store, file).outcome).toBe("project_data_imported");
    expect(pageItem(target.store)).toBeDefined();
  });

  // Spelled +08:00, a Session completed before the coverage sorts after it: the target's hash still holds.
  it.each(IMPORT_PATHS)("keeps an item hidden when the file's Session is not later than the page (%s)", (path) => {
    const target = projectWithPage();
    hidePageItem(target.store, target.projectId);
    expect(
      importThrough(path, target.store, fileWithSession("2031-03-01T11:00:00+08:00", "2031-03-01T03:00:00.000Z"))
        .outcome,
    ).toBe("project_data_imported");
    expect(pageItem(target.store)).toBeUndefined();
  });
});

describe("no hash an import carries reads a page's sections (#659 red team mfix L-b)", () => {
  // The import neither keeps nor spells back a JSON column's times. If a holder an import can write starts to read
  // sections_json, this fails: the spelling back of the JSON column has to come back with it.
  it("leaves every carried hash as it is when a section's time is spelled another way", () => {
    const { store, db, projectId, sessionId } = projectWithPage();
    db.prepare("UPDATE sessions SET content_updated_at = ? WHERE id = ?").run("2031-03-01T05:00:00.000Z", sessionId);
    db.prepare("UPDATE knowledge_pages SET sections_json = json_set(sections_json, '$[0].sourcedThrough', ?)").run(
      "2031-03-01T09:00:00.000Z",
    );
    hidePageItem(store, projectId);
    // As an import leaves every preference it writes.
    db.prepare("UPDATE attention_preferences SET state = 'visible'").run();
    const cleanup = store.createOutstandingCleanupRequest({ projectId, idempotencyKey: "cleanup" });
    expect(cleanup.outcome).toBe("outstanding_cleanup_request_created");
    expect(store.requestAgentReview({ projectRoot: ROOT, idempotencyKey: "review" }).outcome).toBe(
      "agent_review_request",
    );
    const current = () =>
      (STORED_TIME_HASHES.current(db) as ReadonlyArray<ReadonlySet<string>>).map((keys) => [...keys].sort());
    const before = current();
    expect(before.slice(1).map((keys) => keys.length)).toEqual([1, 1]);

    dropTriggers(db, "knowledge_pages");
    db.prepare("UPDATE knowledge_pages SET sections_json = json_set(sections_json, '$[0].sourcedThrough', ?)").run(
      "2031-03-01T01:00:00-08:00",
    );
    expect(current()).toEqual(before);
  });

  it("keeps no respelled time of a JSON column while a streamed file is read", () => {
    const { store } = projectWithPage();
    const bundle = JSON.parse(JSON.stringify(store.exportProjectData({ type: "all" }))) as ProjectDataExport;
    for (const row of bundle.tables.knowledge_pages)
      row.sections_json = JSON.stringify(
        (JSON.parse(String(row.sections_json)) as object[]).map((section) => ({
          ...section,
          sourcedThrough: "2031-03-01T13:00:00+08:00",
        })),
      );
    const input = streamed(bundle);
    try {
      expect(input.instantsRewritten).toBeGreaterThan(0);
      expect(input.respelledTimes.size).toBe(0);
    } finally {
      input.dispose();
    }
  });
});
