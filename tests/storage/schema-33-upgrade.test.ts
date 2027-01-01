import { createHash } from "node:crypto";
import { buildProjections } from "../helpers/build-projections.js";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { DatabaseInitializationError, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { LEGACY_OPEN_REQUEST_REASON } from "../../packages/storage/src/report-versions.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { stampedTables } from "../helpers/stamp-invariant.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Fingerprint = Record<string, { rows: number; hash: string }>;

const tempDirs: string[] = [];

function paths() {
  const root = makeTemporaryDirectory("work-intelligence-schema-33-");
  tempDirs.push(root);
  const projectRoot = join(root, "meadow");
  return { root, projectRoot, databasePath: join(root, "wi.sqlite"), backupDirectory: join(root, "backups") };
}

function expectOutcome<T extends { outcome: string }, O extends T["outcome"]>(
  result: T,
  outcome: O,
): Extract<T, { outcome: O }> {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${result.outcome}`);
  return result as Extract<T, { outcome: O }>;
}

function seed(store: WorkIntelligenceStore, projectRoot: string): void {
  const project = store.addProject("Meadow", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const sessions = [0, 1, 2, 3].map((index) => {
    const result = expectOutcome(
      store.finalizeSession({
        projectRoot,
        idempotencyKey: `seed-${index}`,
        title: `Valve lease step ${index}`,
        summary: `Tuned the sprinkler valve lease, part ${index}.`,
        workSummary: {
          outcomes: [`Lease ${index} holds.`],
          scope: ["src/valve.ts"],
          decisions: [`Keep the lease under ${index + 2} minutes because the coil overheats.`],
          verification: ["pnpm test passed."],
          nextSteps: [`Check valve ${index} after rain.`],
        },
        changedFiles: ["src/valve.ts", `src/zone-${index}.ts`],
        verification: { status: "passed" },
        git: { branch: "main", commitSha: `${index}`.repeat(7).padEnd(40, "a") },
        handoffContent: `# Handoff\nThe valve ${index} sticks when cold.`,
      }),
      "finalized",
    );
    return result.session.id;
  });
  expectOutcome(
    store.attachEvidence({ sessionId: sessions[0]!, kind: "test", reference: "ci://run/1" }),
    "evidence_attached",
  );
  store.linkSessions(
    { sessionId: sessions[0]!, relatedSessionId: sessions[2]!, relation: "related", linked: true },
    "agent",
  );
  expectOutcome(
    store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: "lease-rule",
        kind: "gotcha",
        title: "Valve lease must stay short",
        body: "The valve lease must stay under three minutes or the coil overheats.",
        sessionId: sessions[0]!,
      },
      "agent",
    ),
    "knowledge_recorded",
  );
  store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
  for (const version of [1, 2]) {
    store.saveKnowledgePage({
      projectRoot,
      slug: "architecture",
      idempotencyKey: `page-${version}`,
      sections: [
        { heading: "Modules", content: `Valve driver, revision ${version}.`, sourceSessionIds: [sessions[0]!] },
      ],
    });
    store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
  }
  const request = expectOutcome(store.requestKnowledgeCandidates(projectRoot), "knowledge_candidate_request");
  store.getKnowledgeCandidateContext({ requestId: request.request.id });
  const submitted = expectOutcome(
    store.submitKnowledgeCandidates({
      requestId: request.request.id,
      candidates: ["Valve lease must stay short", "Drip line clogs in frost", "Hose reel jams"].map((title) => ({
        sourceSessionId: sessions[0]!,
        kind: "gotcha" as const,
        title,
        body: `${title}: the valve lease must stay under three minutes or the coil overheats.`,
        rationale: "The handoff describes it.",
      })),
    }),
    "knowledge_candidates_submitted",
  );
  store.decideKnowledgeCandidate({ candidateId: submitted.candidates[1]!.id, decision: "accept" });
  store.decideKnowledgeCandidate({ candidateId: submitted.candidates[2]!.id, decision: "reject" });
  const items = store.listOutstandingItems({ projectRoot, status: "pending" });
  if (items.outcome === "outstanding_items") store.updateOutstandingItemStatus(items.items[0]!.id, "completed", "web");
  store.createReportSynthesisRequest({ period: "week", projectId: project.id, idempotencyKey: "week" });
}

function fingerprint(
  databasePath: string,
  columnsByTable?: Map<string, string[]>,
): {
  tables: Fingerprint;
  columns: Map<string, string[]>;
} {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const names = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all() as Array<{ name: string }>
    )
      .map((row) => row.name)
      .filter((name) => name !== "schema_migrations");
    const columns = new Map<string, string[]>();
    const tables: Fingerprint = {};
    for (const name of names) {
      const own = (db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>).map(
        (column) => column.name,
      );
      const selected = columnsByTable?.get(name) ?? own;
      columns.set(name, selected);
      const list = selected.map((column) => `"${column}"`).join(", ");
      const rows = db.prepare(`SELECT ${list} FROM "${name}" ORDER BY ${list}`).all() as Array<Record<string, unknown>>;
      const hash = createHash("sha256");
      for (const row of rows) hash.update(`${JSON.stringify(selected.map((column) => String(row[column])))}\n`);
      tables[name] = { rows: rows.length, hash: hash.digest("hex") };
    }
    return { tables, columns };
  } finally {
    db.close();
  }
}

function migrationRows(databasePath: string): unknown[] {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all();
  } finally {
    db.close();
  }
}

function schema31Database() {
  const location = paths();
  mkdirSync(location.projectRoot);
  const store = new WorkIntelligenceStore(location.databasePath, { backup: { directory: location.backupDirectory } });
  try {
    seed(store, location.projectRoot);
  } finally {
    store.close();
  }
  const db = new DatabaseSync(location.databasePath);
  try {
    undoMigrationsAfter(db, 31);
  } finally {
    db.close();
  }
  return location;
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("schema 31 to 33 upgrade", () => {
  it("backs up first, keeps every row and value, and does nothing on the next open", () => {
    const location = schema31Database();
    const before = fingerprint(location.databasePath);
    expect(Math.max(...migrationRows(location.databasePath).map((row) => (row as { version: number }).version))).toBe(
      31,
    );

    const store = new WorkIntelligenceStore(location.databasePath, { backup: { directory: location.backupDirectory } });
    try {
      const backups = expectOutcome(store.listBackups(), "database_backups");
      expect(backups.backups).toHaveLength(1);
      expect(backups.backups[0]).toMatchObject({ kind: "migration" });
      expect(backups.backups[0]!.fileName).toContain("pre-migration-v32-");
    } finally {
      store.close();
    }
    // Columns a later migration dropped or converts are compared on both sides without them (56: `is_current` is read
    // into records, and an open report request is failed: checked below).
    const converted = [
      "report_summaries.is_current",
      "report_synthesis_requests.status",
      "report_synthesis_requests.failure_reason",
      // Migration 94: a page's waiting request is a row of its own.
      "knowledge_pages.update_requested_at",
    ];
    // The search tables are derived: migration 77 makes them again, empty, and the search projection builds them.
    const kept = new Map(
      [...before.columns]
        .filter(([table]) => !table.startsWith("search_"))
        .map(([table, columns]) => [table, columns.filter((column) => !converted.includes(`${table}.${column}`))]),
    );
    const keptBeforeTables = fingerprint(
      join(
        location.backupDirectory,
        readdirSync(location.backupDirectory).find((name) => name.endsWith(".sqlite"))!,
      ),
      kept,
    ).tables;
    const afterTables = fingerprint(location.databasePath, kept).tables;
    const created = Object.keys(afterTables).filter((name) => !(name in before.tables));
    expect(created.sort()).toEqual([
      "agent_review_request_items",
      "agent_review_requests",
      "agent_review_submissions",
      "cleared_refs",
      "deletion_record",
      "deletion_scope",
      "graph_file_totals",
      "knowledge_applies",
      "knowledge_page_counts",
      "knowledge_page_deletion_audit",
      "knowledge_page_projects",
      "knowledge_page_sources",
      "knowledge_page_state",
      "knowledge_page_update_requests",
      "knowledge_waiting",
      "open_sessions",
      "path_stats",
      "projection_skips",
      "projection_state",
      "projection_walks",
      "record_changes",
      "report_summary_replacements",
      "search_documents",
      "search_path_refs",
      "search_raw_chunks",
      "session_path_sets",
      "session_paths",
      "session_text_fts",
      "session_text_fts_config",
      "session_text_fts_data",
      "session_text_fts_docsize",
      "session_text_fts_idx",
      "session_text_terms",
      "session_texts",
    ]);
    // An empty full-text index holds its version and its structure; `open_sessions` is filled in from the facts, and
    // `deletion_scope` is one row that names no project. The page's `update_requested_at` became one request.
    const holdsNothing = created.filter(
      (name) =>
        !/^(session_text_fts_(config|data)|open_sessions|deletion_scope|knowledge_page_update_requests)$/.test(name),
    );
    expect(afterTables.knowledge_page_update_requests!.rows).toBe(1);
    expect(holdsNothing.map((name) => afterTables[name]!.rows)).toEqual(holdsNothing.map(() => 0));
    // Every row and value is kept; the counter alone moves, to the largest walk_seq the backfills of migrations 54 and 55 gave.
    // The search tables are built again, and the related-work ones went with migration 79.
    const replaced = (name: string) => /^(search|related_work)_/.test(name);
    const { change_revisions: counterAfter, ...keptAfter } = Object.fromEntries(
      Object.entries(afterTables).filter(([name]) => name in before.tables && !replaced(name)),
    );
    const { change_revisions: counterBefore, ...keptBefore } = Object.fromEntries(
      Object.entries(keptBeforeTables).filter(([name]) => !replaced(name)),
    );
    expect(keptAfter).toEqual(keptBefore);
    expect(counterAfter?.rows).toBe(counterBefore?.rows);
    const reading = new DatabaseSync(location.databasePath, { readOnly: true });
    try {
      // Then migration 56 writes each report request once (its zone is no longer recorded), one step per row, and
      // migration 59 numbers the Evidence above that, in rowid order.
      const { highest } = reading
        .prepare(
          `SELECT MAX(walk_seq) + (SELECT COUNT(*) FROM report_synthesis_requests) AS highest FROM (${stampedTables(
            reading,
          )
            // Tables stamped after migration 59 (64, 65, 77 and 85) are numbered above the Evidence.
            .filter(
              (table) =>
                ![
                  "evidence",
                  "outstanding_cleanup_requests",
                  "report_synthesis_requests",
                  "metadata_backfill_requests",
                  "projects",
                  "knowledge_pages",
                ].includes(table),
            )
            .map((table) => `SELECT walk_seq FROM ${table}`)
            .join(" UNION ALL ")})`,
        )
        .get() as { highest: number };
      const evidence = (
        reading.prepare("SELECT walk_seq FROM evidence ORDER BY rowid").all() as Array<{ walk_seq: number }>
      ).map((row) => row.walk_seq);
      expect(evidence).toEqual(evidence.map((_, index) => highest + 1 + index));
      // Migrations 64, 65, 77 and 85 then number their tables' rows above the Evidence, one step each.
      const later = [
        "outstanding_cleanup_requests",
        "report_synthesis_requests",
        "metadata_backfill_requests",
        "projects",
        "knowledge_pages",
      ]
        .flatMap((table) =>
          (reading.prepare(`SELECT walk_seq FROM ${table}`).all() as Array<{ walk_seq: number }>).map(
            (row) => row.walk_seq,
          ),
        )
        .sort((left, right) => left - right);
      const numbered = highest + evidence.length;
      expect(later).toEqual(later.map((_, index) => numbered + 1 + index));
      expect(reading.prepare("SELECT data_revision FROM change_revisions").get()).toEqual({
        data_revision: numbered + later.length,
      });
    } finally {
      reading.close();
    }

    const reader = new WorkIntelligenceStore(location.databasePath, {
      backup: { directory: location.backupDirectory },
    });
    try {
      buildProjections(reader);
      const hits = reader.search("valve lease");
      expect(Array.isArray(hits) && hits.length).toBeGreaterThan(0);
      expect(reader.getDashboardSummary()).toMatchObject({ finalizedSessions: 4 });
      const candidates = expectOutcome(reader.listKnowledgeCandidates({}), "knowledge_candidates");
      expect(candidates.items).toHaveLength(1);
      expect(candidates.items[0]).not.toHaveProperty("overlaps");
      expect(reader.listSessionsForAgent({ projectRoot: location.projectRoot, commitSha: "1111111" })).toMatchObject({
        items: [{ title: "Valve lease step 1" }],
      });
    } finally {
      reader.close();
    }
    const after = fingerprint(location.databasePath, kept);
    const derived = [
      "search_chunks",
      "search_dirty",
      "search_fts",
      "search_fts_data",
      "search_fts_docsize",
      "search_fts_idx",
      "search_paths",
      "related_work_dirty",
      "related_work_paths",
      // Checked above: the counter moved to the largest walk_seq of the backfill.
      "change_revisions",
    ];
    for (const [table, value] of Object.entries(keptBeforeTables)) {
      if (!(table in before.tables)) continue;
      if (!derived.includes(table)) expect({ table, ...after.tables[table] }).toEqual({ table, ...value });
    }
    const upgraded = new DatabaseSync(location.databasePath, { readOnly: true });
    try {
      expect(upgraded.prepare("SELECT status, failure_reason FROM report_synthesis_requests").all()).toEqual([
        { status: "failed", failure_reason: LEGACY_OPEN_REQUEST_REASON },
      ]);
      expect(
        upgraded.prepare("SELECT COUNT(*) AS count FROM knowledge_candidates WHERE overlaps_json IS NOT NULL").get(),
      ).toEqual({ count: 0 });
      // Migration 33 made both; migration 63 drops the live-Session one, a prefix of another index.
      expect(
        upgraded
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (?, ?) ORDER BY name")
          .all("idx_sessions_commit_sha", "idx_sessions_live_project"),
      ).toEqual([{ name: "idx_sessions_commit_sha" }]);
    } finally {
      upgraded.close();
    }

    const migrations = migrationRows(location.databasePath);
    expect(migrations.at(-1)).toMatchObject({ version: LATEST_SCHEMA_VERSION });
    const reopened = new WorkIntelligenceStore(location.databasePath, {
      backup: { directory: location.backupDirectory },
    });
    try {
      expect(expectOutcome(reopened.listBackups(), "database_backups").backups).toHaveLength(1);
    } finally {
      reopened.close();
    }
    expect(migrationRows(location.databasePath)).toEqual(migrations);
  });

  it("does not migrate when the pre-migration backup cannot be written", () => {
    const location = schema31Database();
    writeFileSync(location.backupDirectory + "-blocked", "not a directory");
    const before = fingerprint(location.databasePath);

    let error: unknown;
    try {
      new WorkIntelligenceStore(location.databasePath, {
        backup: { directory: join(location.backupDirectory + "-blocked", "inside") },
      }).close();
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DatabaseInitializationError);
    expect((error as DatabaseInitializationError).code).toBe("DATABASE_MIGRATION_BACKUP_FAILED");
    expect(Math.max(...migrationRows(location.databasePath).map((row) => (row as { version: number }).version))).toBe(
      31,
    );
    expect(fingerprint(location.databasePath).tables).toEqual(before.tables);
  });
});
