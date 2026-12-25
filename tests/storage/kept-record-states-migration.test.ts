import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import type { KnowledgeService } from "../../packages/storage/src/knowledge-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

const directories: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/**
 * Builds the four confirmation shapes with today's code, then turns the database back into what a 1.7 build left:
 * the withdrawn row deleted (a 1.7 withdrawal deleted it), one feedback row missing as if its import was skipped
 * (its Knowledge still shows that confirmation), and schema 47.
 */
function confirmationsBeforeTheFix() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  const tick = () => vi.setSystemTime(Date.now() + 60_000);
  const directory = mkdtempSync(join(tmpdir(), "wi-confirmation-repair-"));
  directories.push(directory);
  const root = join(directory, "project");
  mkdirSync(root);
  const databasePath = join(directory, "work.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  const project = store.addProject("Repair fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  const record = (title: string) => {
    const result = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: title,
      kind: "gotcha",
      title,
      body: title,
    });
    if (result.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
    return result.knowledge.id;
  };
  const confirm = (knowledgeId: string) => {
    tick();
    store.updateKnowledge({ projectRoot: root, knowledgeId, confirm: true });
    return new Date().toISOString();
  };
  const live = record("Live");
  confirm(live);
  const withdrawn = record("Withdrawn");
  const withdrawnAt = confirm(withdrawn);
  tick();
  const service = (store as unknown as { knowledgeService: KnowledgeService }).knowledgeService;
  expect(service.withdrawConfirmation(project.id, withdrawn, withdrawnAt)?.withdrawn).toBe(true);
  const reversedAt = new Date().toISOString();
  const bySession = record("By Session");
  tick();
  store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "reporting",
    title: "Reporting Session",
    summary: "Reports applied Knowledge.",
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
    appliedKnowledgeIds: [bySession],
  });
  const notImported = record("Not imported");
  confirm(notImported);
  store.close();

  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("DELETE FROM knowledge_feedback WHERE reversed_at IS NOT NULL");
  db.prepare("DELETE FROM knowledge_feedback WHERE knowledge_id = ?").run(notImported);
  undoMigrationsAfter(db, 47);
  return { db, ids: { live, withdrawn, bySession, notImported }, withdrawnAt, reversedAt };
}

const ADDED = [
  ["session_decisions", "retired_at"],
  ["knowledge_feedback", "reversed_at"],
  ["session_links", "removed_at"],
  ["session_links", "changed_at"],
] as const;

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).some(
    (entry) => entry.name === column,
  );
}

describe("kept-record-states migration", () => {
  it("upgrades from schema 47 by adding nullable columns only, without moving data_revision", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initializeWorkIntelligenceDatabase(db, ":memory:");
      undoMigrationsAfter(db, 47);
      for (const [table, column] of ADDED) expect(hasColumn(db, table, column)).toBe(false);
      const revision = () => db.prepare("SELECT data_revision AS value FROM change_revisions").get();
      const before = revision();
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db, { timeHashes: null, attentionChoices: null });
      db.exec("COMMIT");
      for (const [table, column] of ADDED) expect(hasColumn(db, table, column)).toBe(true);
      expect(revision()).toEqual(before);
      expect(db.prepare("SELECT name FROM schema_migrations WHERE version = 48").get()).toEqual({
        name: "kept-record-states",
      });
    } finally {
      db.close();
    }
  });

  it("puts a confirmation withdrawn before the fix back as reversed and leaves the others alone, including one the Knowledge still shows", () => {
    const { db, ids, withdrawnAt, reversedAt } = confirmationsBeforeTheFix();
    try {
      const rows = () =>
        db
          .prepare("SELECT knowledge_id, kind, occurred_at, reversed_at FROM knowledge_feedback ORDER BY rowid")
          .all() as Array<{ knowledge_id: string; kind: string; occurred_at: string; reversed_at: string | null }>;
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db, { timeHashes: null, attentionChoices: null });
      db.exec("COMMIT");

      const byKnowledge = new Map(rows().map((row) => [row.knowledge_id, row]));
      expect(byKnowledge.get(ids.live)).toMatchObject({ kind: "manual_confirm", reversed_at: null });
      expect(byKnowledge.get(ids.bySession)).toMatchObject({ kind: "applied", reversed_at: null });
      expect(byKnowledge.get(ids.withdrawn)).toEqual({
        knowledge_id: ids.withdrawn,
        kind: "manual_confirm",
        occurred_at: withdrawnAt,
        reversed_at: reversedAt,
      });
      expect(
        db.prepare("SELECT last_confirmed_at IS NOT NULL AS shown FROM knowledge WHERE id = ?").get(ids.notImported),
      ).toEqual({ shown: 1 });
      expect(byKnowledge.has(ids.notImported)).toBe(false);
      expect(rows()).toHaveLength(3);

      const again = rows();
      undoMigrationsAfter(db, 47);
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db, { timeHashes: null, attentionChoices: null });
      db.exec("COMMIT");
      expect(rows().map((row) => row.knowledge_id)).toEqual(again.map((row) => row.knowledge_id));
    } finally {
      db.close();
    }
  });
});
