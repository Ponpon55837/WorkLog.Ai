import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageContext } from "../../packages/core/src/index.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { applyMigrationsThrough, undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { currentReviewToken } from "../helpers/knowledge-page-fixture.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const SLUG = "architecture";
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const revision = (db: DatabaseSync) =>
  Number(db.prepare("SELECT data_revision FROM change_revisions").get()!.data_revision);

function setup() {
  const root = makeTemporaryDirectory("wi-page-position-");
  tempDirs.push(root);
  const projectRoot = join(root, "apiary");
  mkdirSync(projectRoot);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const projectId = store.addProject("Apiary", projectRoot).id;
  store.updateProject(projectId, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  const db = (store as unknown as { db: DatabaseSync }).db;
  let counter = 0;
  const finalize = () => {
    vi.advanceTimersByTime(60_000);
    counter += 1;
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${counter}`,
      title: `Session ${counter}`,
      summary: `Summary ${counter}.`,
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    vi.advanceTimersByTime(1);
    return result.session.id;
  };
  const read = () => {
    const result = store.getKnowledgePageContext({ projectRoot, slug: SLUG });
    if (result.outcome !== "knowledge_page_context") throw new Error("Expected a page context.");
    return result as KnowledgePageContext;
  };
  const newIds = () => read().sessions.flatMap((session) => (session.reasons?.includes("new") ? [session.id] : []));
  const write = (source: string) => {
    store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
    const saved = store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: "first",
      reviewToken: read().reviewToken,
      sections: [{ heading: "Hive", content: "Excluders go first.", sourceSessionIds: [source] }],
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected a saved page.");
    return saved.page.id;
  };
  const stored = () =>
    db
      .prepare(
        `SELECT covered_through_completed_at AS at, covered_through_session_id AS id,
                checked_through_session_id AS label FROM knowledge_pages WHERE slug = ?`,
      )
      .get(SLUG) as { at: string | null; id: string | null; label: string | null };
  const upgradeAgain = () => {
    undoMigrationsAfter(db, 71);
    // Migration 85 stamps the pages, which moves the revision by design, so the revision is read before it.
    applyMigrationsThrough(db, 84);
    const stamped = revision(db);
    db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(db, { timeHashes: null });
    db.exec("COMMIT");
    return stamped;
  };
  return { store, projectRoot, db, finalize, read, newIds, write, stored, upgradeAgain };
}

describe("a Knowledge page's stored position", () => {
  it("stays where the check put it when the checked Session's completion time changes", () => {
    const { store, projectRoot, db, finalize, newIds, write, stored } = setup();
    write(finalize());
    const checked = finalize();
    const between = finalize();
    store.markKnowledgePageChecked({
      projectRoot,
      slug: SLUG,
      throughSessionId: checked,
      reviewToken: currentReviewToken(store, projectRoot, SLUG),
    });
    const position = stored();
    expect(position.id).toBe(checked);

    db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run("2030-02-01T00:00:00.000Z", checked);

    expect(stored()).toEqual(position);
    expect(newIds()).toEqual([between, checked]);
  });

  it("is never absent after a Web edit", () => {
    const { store, finalize, write, stored, newIds } = setup();
    const source = finalize();
    const pageId = write(source);
    finalize();
    vi.advanceTimersByTime(60_000);
    const edited = store.updateKnowledgePage({
      pageId,
      sections: [{ heading: "Hive", content: "Edited by hand.", sourceSessionIds: [source] }],
      baseVersion: 1,
    });
    if (edited.outcome !== "knowledge_page_updated") throw new Error("Expected an edit.");
    expect(stored()).toMatchObject({ at: edited.page.sourcedThrough, id: null });
    expect(newIds()).toEqual([]);
  });
});

describe("migration 72 fills in the positions", () => {
  const unstore = (db: DatabaseSync, label: string | null) =>
    db
      .prepare(
        `UPDATE knowledge_pages SET covered_through_completed_at = NULL, covered_through_session_id = NULL,
           checked_through_session_id = ?`,
      )
      .run(label);
  it("gives a page without a position its save time, leaving the pending Sessions as they were", () => {
    const { db, finalize, newIds, write, stored, upgradeAgain } = setup();
    write(finalize());
    const pending = [finalize(), finalize()];
    unstore(db, null);
    const saved = (db.prepare("SELECT sourced_through FROM knowledge_pages").get() as { sourced_through: string })
      .sourced_through;
    const before = revision(db);

    const upgraded = upgradeAgain();

    expect(stored()).toEqual({ at: saved, id: null, label: null });
    // Migration 77 numbers the one project; nothing else moves it.
    expect(upgraded).toBe(before + 1);
    expect(newIds()).toEqual(pending);
  });

  it("moves to a later checked Session, clears a label behind the position, and changes nothing the second time", () => {
    const { db, finalize, write, stored, upgradeAgain } = setup();
    const early = finalize();
    write(early);
    const later = finalize();
    unstore(db, later);
    upgradeAgain();
    expect(stored()).toMatchObject({ id: later, label: later });

    unstore(db, early);
    upgradeAgain();
    expect(stored()).toMatchObject({ id: null, label: null });

    const rows = () => db.prepare("SELECT * FROM knowledge_pages").all();
    const settled = rows();
    const changes = () => (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
    const sql = [
      `UPDATE knowledge_pages SET covered_through_completed_at = COALESCE(sourced_through, '')
       WHERE version > 0 AND covered_through_completed_at IS NULL`,
      `UPDATE knowledge_pages SET covered_through_completed_at = s.completed_at, covered_through_session_id = s.id
       FROM sessions s WHERE s.id = knowledge_pages.checked_through_session_id AND s.project_id = knowledge_pages.project_id
         AND knowledge_pages.version > 0
         AND (covered_through_completed_at < s.completed_at OR (covered_through_completed_at = s.completed_at
           AND (covered_through_session_id IS NULL OR covered_through_session_id < s.id)))`,
    ];
    const counted = changes();
    for (const statement of sql) db.exec(statement);
    expect(changes()).toBe(counted);
    expect(rows()).toEqual(settled);
  });

  it("gives a page that was never written no position", () => {
    const { store, projectRoot, stored, upgradeAgain } = setup();
    store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
    upgradeAgain();
    expect(stored()).toEqual({ at: null, id: null, label: null });
  });
});

describe("two machines that differ only in where a page was checked", () => {
  it("merge the later position with no content conflict", () => {
    const { store, projectRoot, finalize, write, stored } = setup();
    write(finalize());
    const later = finalize();
    const projectId = store.listProjects()[0]!.id;
    const exported = () => store.exportProjectData({ projectIds: [projectId] });
    const behind = exported();
    store.markKnowledgePageChecked({
      projectRoot,
      slug: SLUG,
      throughSessionId: later,
      reviewToken: currentReviewToken(store, projectRoot, SLUG),
    });
    const ahead = exported();

    const other = new WorkIntelligenceStore(":memory:");
    stores.push(other);
    other.importProjectData({ bundle: behind });
    const preview = other.previewProjectDataImport({ bundle: ahead, strategy: "newer-wins" });
    expect(preview.conflictGroups).toEqual([]);
    other.importProjectData({ bundle: ahead, strategy: "newer-wins" });
    const merged = (other as unknown as { db: DatabaseSync }).db
      .prepare("SELECT covered_through_session_id AS id FROM knowledge_pages")
      .get() as { id: string };
    expect(merged.id).toBe(stored().id);
  });
});
