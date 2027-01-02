/*
 * An import changes rows without passing the Session write paths, so it holds the same two rules itself:
 *   receipt_revision moves  <=> (not visible and visible') or (visible' and completed_at' < completed_at)
 *   a record not in progress keeps no identity of a checkout (the K_local events)
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;
const day = (dayOfMonth: number): string => new Date(Date.UTC(2030, 10, dayOfMonth, 10)).toISOString();

function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 10, 20));
  const root = makeTemporaryDirectory("wi-import-visibility-");
  tempDirs.push(root);
  mkdirSync(join(root, "harbor"));
  const projectRoot = canonicalizeProjectRoot(join(root, "harbor"));
  const open = () => {
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    return store;
  };
  const source = open();
  const project = source.addProject("Harbor", projectRoot);
  source.updateProject(project.id, { status: "tracked" });
  const finalize = (
    store: WorkIntelligenceStore,
    key: string,
    status: "in_progress" | "passed",
    completedAt: string,
    changedFiles: string[] = [],
  ) => {
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `${key} summary.`,
      changedFiles,
      completedAt,
      verification: { status },
    });
    if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session for ${key}.`);
    return result.session.id;
  };
  const target = open();
  const exportSource = () =>
    JSON.parse(JSON.stringify(source.exportProjectData({ projectIds: [project.id] }))) as ProjectDataExport;
  const importIntoTarget = (bundle = exportSource()) => {
    vi.advanceTimersByTime(1);
    const imported = target.importProjectData({ bundle, strategy: "newer-wins" });
    target.updateProject(project.id, { status: "tracked" });
    return imported;
  };
  const stored = (id: string) =>
    handle(target).prepare("SELECT receipt_revision, completed_at FROM sessions WHERE id = ?").get(id) as {
      receipt_revision: number;
      completed_at: string;
    };
  const facts = (store: WorkIntelligenceStore, id: string) =>
    (
      handle(store)
        .prepare(
          `SELECT json_extract(details_json, '$.field') AS field FROM work_events
           WHERE session_id = ? AND json_extract(details_json, '$.field') IS NOT NULL ORDER BY field`,
        )
        .all(id) as Array<{ field: string }>
    ).map((row) => row.field);
  const addFacts = (store: WorkIntelligenceStore, id: string) => {
    const insert = handle(store).prepare(
      `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at, origin)
       VALUES (?, ?, 'note', 'fact', ?, ?, 'server')`,
    );
    insert.run(`${id}-base`, id, JSON.stringify({ field: "segmentBase", local: "a".repeat(64) }), day(1));
    insert.run(`${id}-print`, id, JSON.stringify({ field: "baselineFingerprint", worktree: "b".repeat(64) }), day(1));
    insert.run(`${id}-start`, id, JSON.stringify({ field: "startSource" }), day(1));
  };
  return { source, target, project, projectRoot, finalize, importIntoTarget, exportSource, stored, facts, addFacts };
}

describe("an import that changes what a Session shows", () => {
  it("moves the receipt revision when the file finishes a record, so a page reviewed before lists it as late", () => {
    const { source, target, projectRoot, finalize, importIntoTarget, stored } = setup();
    const slug = "architecture";
    finalize(source, "seed", "passed", day(1));
    const open = finalize(source, "open", "in_progress", day(9), ["src/harbor/routes.ts"]);
    importIntoTarget();
    const cited = finalize(target, "cited", "passed", day(10), ["src/harbor/routes.ts"]);
    finalize(target, "latest", "passed", day(12));
    target.requestKnowledgePageUpdate({ projectRoot, slug });
    vi.advanceTimersByTime(1);
    const context = target.getKnowledgePageContext({ projectRoot, slug });
    if (context.outcome !== "knowledge_page_context" || !("mode" in context)) throw new Error("Expected a full read.");
    const saved = target.saveKnowledgePage({
      projectRoot,
      slug,
      idempotencyKey: "v1",
      sections: [{ heading: "Harbor", content: "The harbor work is cited here.", sourceSessionIds: [cited] }],
      reviewToken: context.reviewToken,
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(`Expected a save, got ${saved.outcome}.`);
    const lateCount = () => {
      const listed = target.listKnowledgePages({ projectRoot });
      if (listed.outcome !== "knowledge_pages") throw new Error("Expected the page.");
      return listed.items[0]?.lateSessionCount;
    };
    expect(lateCount() ?? 0).toBe(0);
    const before = stored(open).receipt_revision;

    finalize(source, "open", "passed", day(9), ["src/harbor/routes.ts"]);
    expect(importIntoTarget().updates.sessions).toBe(1);

    expect(stored(open).receipt_revision).toBeGreaterThan(before);
    expect(lateCount()).toBe(1);
  });

  it.each([
    ["nobody can read its verification", '{"status":', ["baselineFingerprint", "segmentBase", "startSource", "title"]],
    ["it is finished", '{"status":"passed"}', ["startSource", "title"]],
  ])("keeps or drops the identity of this checkout when %s", (_when, verification, kept) => {
    const { source, target, finalize, importIntoTarget, facts, addFacts } = setup();
    const open = finalize(source, "open", "in_progress", day(9));
    handle(source).prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(verification, open);
    importIntoTarget();
    addFacts(target, open);
    handle(source)
      .prepare("UPDATE sessions SET title = 'Renamed', updated_at = ?1, content_updated_at = ?1 WHERE id = ?2")
      .run(day(21), open);

    expect(importIntoTarget().updates.sessions).toBe(1);

    expect(facts(target, open)).toEqual(kept);
  });

  it("moves it for a completion time moved earlier, and not for a change that keeps it", () => {
    const { source, finalize, importIntoTarget, stored } = setup();
    const done = finalize(source, "done", "passed", day(9));
    importIntoTarget();
    const before = stored(done).receipt_revision;

    handle(source)
      .prepare("UPDATE sessions SET title = 'Renamed', updated_at = ?1, content_updated_at = ?1 WHERE id = ?2")
      .run(day(21), done);
    expect(importIntoTarget().updates.sessions).toBe(1);
    expect(stored(done).receipt_revision).toBe(before);

    handle(source)
      .prepare("UPDATE sessions SET completed_at = ?1, updated_at = ?2, content_updated_at = ?2 WHERE id = ?3")
      .run(day(2), day(22), done);
    expect(importIntoTarget().updates.sessions).toBe(1);
    expect(stored(done)).toEqual({ completed_at: day(2), receipt_revision: expect.any(Number) });
    expect(stored(done).receipt_revision).toBeGreaterThan(before);
  });
});

describe("an import and the identity of a checkout", () => {
  it("drops the identity of a record the file finishes, and keeps the other facts", () => {
    const { source, target, finalize, importIntoTarget, facts, addFacts } = setup();
    const open = finalize(source, "open", "in_progress", day(9));
    importIntoTarget();
    addFacts(target, open);

    finalize(source, "open", "passed", day(9));
    importIntoTarget();

    expect(facts(target, open)).toEqual(["startSource"]);
  });

  it("does not give a finished record its identity back from an older file, and says so in the counts", () => {
    const { source, target, finalize, importIntoTarget, exportSource, facts, addFacts } = setup();
    const open = finalize(source, "open", "in_progress", day(9));
    addFacts(source, open);
    const older = exportSource();
    importIntoTarget(older);
    expect(facts(target, open)).toEqual(["baselineFingerprint", "segmentBase", "startSource"]);
    finalize(target, `record:${open}`, "passed", day(9));
    handle(target).prepare("DELETE FROM work_events WHERE session_id = ?").run(open);

    const imported = importIntoTarget(older);

    expect(facts(target, open)).toEqual(["startSource"]);
    expect(imported.skipped.work_events).toBe(2);
  });

  it("does not store the identity of a finished record a file brings whole", () => {
    const { source, target, finalize, importIntoTarget, exportSource, facts, addFacts } = setup();
    const done = finalize(source, "done", "passed", day(9));
    addFacts(source, done);

    const imported = importIntoTarget(exportSource());

    expect(facts(target, done)).toEqual(["startSource"]);
    expect(imported.additions.work_events).toBe(2);
    expect(imported.skipped.work_events).toBe(2);
  });
});
