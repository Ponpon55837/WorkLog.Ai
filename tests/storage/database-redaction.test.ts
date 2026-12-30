import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { indexSearch } from "../helpers/build-projections.js";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { DERIVED_TABLES } from "../../packages/storage/src/projector/derived-tables.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { indexedChunks } from "../helpers/indexed-chunks.js";
import { asRead } from "../helpers/submit-as-read.js";

const tempDirs: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("database redaction", () => {
  it("masks architecture JSON values during maintenance without corrupting its source", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-architecture-redaction-"));
    tempDirs.push(directory);
    const databasePath = join(directory, "test.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const project = store.addProject("Architecture fixture", directory);
    store.updateProject(project.id, { status: "tracked" });
    const result = store.finalizeSession({
      projectRoot: directory,
      idempotencyKey: "architecture",
      title: "Architecture",
      summary: "Saved",
      diagrams: [
        {
          title: "API",
          kind: "architecture",
          formatVersion: 1,
          source: JSON.stringify({ version: 1, nodes: [{ id: "api", label: "API" }] }),
        },
      ],
    });
    if (result.outcome !== "finalized") throw new Error("Expected session");
    const token = `ghp_${"D".repeat(36)}`;
    store.close();
    const seed = new DatabaseSync(databasePath);
    seed.prepare("UPDATE session_diagrams SET source = ?").run(
      JSON.stringify({
        version: 1,
        nodes: [{ id: "api", label: "API", description: `quoted "deploy ${token}"` }],
        edges: [],
        groups: [],
        paths: [],
      }),
    );
    seed.close();
    expect(redactDatabase({ databasePath }).redactions.total).toBe(1);
    expect(
      redactDatabase({ databasePath, apply: true, backup: { directory: join(directory, "backups") } }).redactions.total,
    ).toBe(1);
    const read = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = read.prepare("SELECT source FROM session_diagrams").get() as { source: string };
      expect(JSON.parse(row.source).nodes[0].description).not.toContain(token);
      expect(JSON.parse(row.source).nodes[0].id).toBe("api");
    } finally {
      read.close();
    }
  });

  it("masks changed-file references in stored rows and leaves their paths", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-provenance-redaction-"));
    tempDirs.push(directory);
    const databasePath = join(directory, "test.sqlite");
    const store = new WorkIntelligenceStore(databasePath);
    const project = store.addProject("Provenance fixture", directory);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: directory,
      idempotencyKey: "provenance",
      title: "Provenance",
      summary: "Saved",
      changedFiles: ["a.ts"],
    });
    store.close();
    if (finalized.outcome !== "finalized") throw new Error("Expected session");
    const token = `gh${""}p_${"E".repeat(36)}`;
    const path = `src/${token}.ts`;
    const seed = new DatabaseSync(databasePath);
    seed
      .prepare("UPDATE sessions SET changed_files_provenance_json = ?")
      .run(JSON.stringify([{ path, sources: ["agent"], references: [`run ${token}`] }]));
    seed.close();
    const stored = (): { provenance: string; count: number } => {
      const read = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return read
          .prepare("SELECT changed_files_provenance_json AS provenance, redaction_count AS count FROM sessions")
          .get() as { provenance: string; count: number };
      } finally {
        read.close();
      }
    };
    const before = stored();

    expect(redactDatabase({ databasePath })).toMatchObject({ affectedSessions: 1, redactions: { total: 1 } });
    expect(stored()).toEqual(before);
    const backup = { directory: join(directory, "backups") };
    expect(redactDatabase({ databasePath, apply: true, backup }).redactions.total).toBe(1);

    const [entry] = JSON.parse(stored().provenance) as Array<{ path: string; references: string[] }>;
    expect(entry!.path).toBe(path);
    expect(entry!.references.join()).not.toContain(token);
    expect(stored().count).toBe(before.count + 1);
    expect(redactDatabase({ databasePath }).redactions.total).toBe(0);
  });

  it("keeps dry-run read-only and backs up before one transactional rewrite", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-redaction-"));
    tempDirs.push(directory);
    const databasePath = join(directory, "test.sqlite");
    const backupDirectory = join(directory, "backups");
    const projectRoot = join(directory, "project");
    mkdirSync(projectRoot);
    const token = `ghp_${"A".repeat(36)}`;
    const store = new WorkIntelligenceStore(databasePath);
    stores.push(store);
    const project = store.addProject("Redaction fixture", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot,
      idempotencyKey: "redaction-legacy-fixture",
      title: "舊資料遮蔽測試",
      summary: "不含敏感文字的初始摘要。",
      handoffContent: "安全的初始交接。",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["Synthetic redaction item"],
      },
      completedAt: "2026-09-20T10:00:00.000Z",
    });
    if (finalized.outcome !== "finalized") {
      throw new Error("The test Session must be finalized.");
    }
    store.attachEvidence({ sessionId: finalized.session.id, kind: "test", reference: "fixture", summary: "safe" });
    store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: "redaction-legacy-knowledge",
        kind: "procedure",
        title: "測試知識",
        body: "安全的初始內容。",
        sessionId: finalized.session.id,
      },
      "agent",
    );

    const seed = new DatabaseSync(databasePath);
    try {
      seed.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(`舊摘要 ${token}`, finalized.session.id);
      seed.prepare("UPDATE work_events SET summary = ? WHERE session_id = ?").run(token, finalized.session.id);
      seed.prepare("UPDATE raw_snapshots SET content = ? WHERE session_id = ?").run(token, finalized.session.id);
      seed.prepare("UPDATE evidence SET summary = ? WHERE session_id = ?").run(token, finalized.session.id);
      seed.prepare("UPDATE knowledge SET body = ? WHERE session_id = ?").run(token, finalized.session.id);
      seed
        .prepare("UPDATE outstanding_items SET text = ? WHERE source_session_id = ?")
        .run(token, finalized.session.id);
    } finally {
      seed.close();
    }
    store.recall({ q: token, projectRoot });
    const beforeRedaction = store.getChangeToken();
    store.close();
    stores.splice(stores.indexOf(store), 1);

    const preview = redactDatabase({ databasePath });
    expect(preview).toMatchObject({ mode: "dry_run", affectedSessions: 1, redactions: { total: 6 } });
    const unchanged = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(
        (
          unchanged.prepare("SELECT summary FROM sessions WHERE id = ?").get(finalized.session.id) as {
            summary: string;
          }
        ).summary,
      ).toContain(token);
      expect(
        (
          unchanged.prepare("SELECT redaction_count FROM sessions WHERE id = ?").get(finalized.session.id) as {
            redaction_count: number;
          }
        ).redaction_count,
      ).toBe(0);
    } finally {
      unchanged.close();
    }

    const applied = redactDatabase({ databasePath, apply: true, backup: { directory: backupDirectory } });
    expect(applied).toMatchObject({ mode: "applied", affectedSessions: 1, redactions: { total: 6 } });
    expect(applied.backupFileName).toBeTruthy();
    expect(existsSync(join(backupDirectory, applied.backupFileName ?? ""))).toBe(true);
    const redactedStore = new WorkIntelligenceStore(databasePath);
    stores.push(redactedStore);
    expect(redactedStore.getChangeToken().dataRevision).toBeGreaterThan(beforeRedaction.dataRevision);

    const verify = new DatabaseSync(databasePath);
    try {
      const textRows = [
        verify.prepare("SELECT summary FROM sessions WHERE id = ?").get(finalized.session.id),
        verify.prepare("SELECT summary FROM work_events WHERE session_id = ?").get(finalized.session.id),
        verify.prepare("SELECT content FROM raw_snapshots WHERE session_id = ?").get(finalized.session.id),
        verify.prepare("SELECT summary FROM evidence WHERE session_id = ?").get(finalized.session.id),
        verify.prepare("SELECT body FROM knowledge WHERE session_id = ?").get(finalized.session.id),
        verify.prepare("SELECT text FROM outstanding_items WHERE source_session_id = ?").get(finalized.session.id),
      ];
      expect(JSON.stringify(textRows)).not.toContain(token);
      expect(
        (
          verify.prepare("SELECT redaction_count FROM sessions WHERE id = ?").get(finalized.session.id) as {
            redaction_count: number;
          }
        ).redaction_count,
      ).toBe(6);
      expect((verify.prepare("SELECT COUNT(*) AS count FROM search_documents").get() as { count: number }).count).toBe(
        0,
      );
      indexSearch(verify);
      expect(JSON.stringify(indexedChunks(verify))).not.toContain(token);
      expect(
        (
          verify
            .prepare("SELECT COUNT(*) AS count FROM search_documents WHERE doc_type = 'session' AND doc_id = ?")
            .get(finalized.session.id) as { count: number }
        ).count,
      ).toBeGreaterThan(0);
    } finally {
      verify.close();
    }
  });

  it("masks Agent review reasons stored on decisions and snapshot items", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-review-redaction-"));
    tempDirs.push(directory);
    const databasePath = join(directory, "test.sqlite");
    const projectRoot = join(directory, "project");
    mkdirSync(projectRoot);
    const token = `ghp_${"C".repeat(36)}`;
    const store = new WorkIntelligenceStore(databasePath);
    stores.push(store);
    const project = store.addProject("Review redaction fixture", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot,
      idempotencyKey: "review-redaction-session",
      title: "審查理由遮蔽測試",
      summary: "不含敏感文字的摘要。",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: "Fictional autonomous choice", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
      completedAt: "2026-09-20T10:00:00.000Z",
    });
    if (finalized.outcome !== "finalized") throw new Error("The test Session must be finalized.");
    const request = store.requestAgentReview({ projectRoot, idempotencyKey: "review-redaction-request" });
    if (request.outcome !== "agent_review_request") throw new Error("Expected a review request.");
    const decisionId = store.getSessionDetail(finalized.session.id)!.decisions![0]!.id;
    store.submitAgentReviewVerdicts(
      asRead(store, {
        requestId: request.request.id,
        idempotencyKey: "review-redaction-submit",
        verdicts: [{ itemKind: "decision", itemId: decisionId, verdict: "confirm", reason: "Safe reason." }],
      }),
    );
    store.close();
    stores.splice(stores.indexOf(store), 1);

    const seed = new DatabaseSync(databasePath);
    try {
      seed.prepare("UPDATE session_decisions SET review_reason = ? WHERE id = ?").run(token, decisionId);
      seed.prepare("UPDATE agent_review_request_items SET reason = ? WHERE item_id = ?").run(token, decisionId);
    } finally {
      seed.close();
    }

    expect(redactDatabase({ databasePath, apply: true })).toMatchObject({ mode: "applied", redactions: { total: 2 } });
    const check = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(JSON.stringify(check.prepare("SELECT review_reason FROM session_decisions").all())).not.toContain(token);
      expect(JSON.stringify(check.prepare("SELECT reason FROM agent_review_request_items").all())).not.toContain(token);
    } finally {
      check.close();
    }
  });

  /*
   * #672 F8: the apply connection now comes from openDatabaseConnection, so it runs with foreign_keys = ON (and the
   * 16 MB cache and WAL size limit; busy_timeout is 0 after the exclusive lock, as before). The rewrite only updates
   * text columns, so no foreign-key action may fire and a row that already breaks a foreign key must not stop it.
   */
  it("rewrites under foreign_keys = ON without firing foreign-key actions, even beside a broken reference", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-redaction-fk-"));
    tempDirs.push(directory);
    const databasePath = join(directory, "test.sqlite");
    const projectRoot = join(directory, "project");
    mkdirSync(projectRoot);
    const token = `ghp_${"F".repeat(36)}`;
    const store = new WorkIntelligenceStore(databasePath);
    const project = store.addProject("Foreign key fixture", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot,
      idempotencyKey: "redaction-fk",
      title: "Foreign key fixture",
      summary: "Safe summary.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Synthetic item"] },
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected session");
    store.close();
    const seed = new DatabaseSync(databasePath);
    try {
      seed.prepare("UPDATE sessions SET summary = ?").run(`Summary ${token}`);
      seed.prepare("UPDATE work_events SET summary = ?").run(token);
      seed.prepare("UPDATE outstanding_items SET text = ?").run(token);
      // A work event whose Session is gone: written with foreign keys off, as an old file or another tool could.
      seed.exec("PRAGMA foreign_keys = OFF");
      seed
        .prepare(
          `INSERT INTO work_events (id, session_id, type, summary, occurred_at)
           SELECT 'orphan-event', 'missing-session', type, ?, occurred_at FROM work_events LIMIT 1`,
        )
        .run(token);
    } finally {
      seed.close();
    }
    const counts = () => {
      const db = new DatabaseSync(databasePath, { readOnly: true });
      try {
        const tables = (
          db
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_%'",
            )
            .all() as Array<{ name: string }>
        ).map((row) => row.name);
        // A redaction forgets what is derived for projections (#659); this is about the rows it must not remove.
        const kept = tables.filter((table) => !(DERIVED_TABLES as readonly string[]).includes(table));
        return {
          rows: Object.fromEntries(
            kept.map((table) => [table, (db.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n]),
          ),
          broken: db.prepare("PRAGMA foreign_key_check").all().length,
        };
      } finally {
        db.close();
      }
    };
    const before = counts();
    const result = redactDatabase({ databasePath, apply: true, backup: { directory: join(directory, "backups") } });
    expect(result.redactions.total).toBeGreaterThanOrEqual(4);
    expect(counts()).toEqual(before);
    expect(before.broken).toBe(1);
    const read = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(read.prepare("SELECT summary FROM work_events WHERE id = 'orphan-event'").get()).not.toEqual({
        summary: token,
      });
    } finally {
      read.close();
    }
  });

  // #672 N5: the apply connection's settings meet a file that is not a database first; the answer names the file.
  it("calls a file that is not a database invalid without sending the user to check permissions", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-redaction-not-sqlite-"));
    tempDirs.push(directory);
    const databasePath = join(directory, "notes.sqlite");
    writeFileSync(databasePath, "Synthetic notes that are not a database. ".repeat(200), "utf8");
    let failure: unknown;
    try {
      redactDatabase({ databasePath, apply: true, backup: { directory: join(directory, "backups") } });
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ code: "DATABASE_INVALID" });
    expect((failure as Error).message).toMatch(/不是 Work Intelligence 資料庫或已損壞/);
    expect((failure as Error).message).not.toMatch(/權限/);
  });
});
