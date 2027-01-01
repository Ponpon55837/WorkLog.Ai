import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import {
  createReadOnlySnapshot,
  evaluateRecallQuestions,
  parseRecallEvaluationQuestions,
} from "../../apps/mcp/src/recall-evaluation.js";
import { indexedChunks } from "../helpers/indexed-chunks.js";
import { searchPathRows } from "../helpers/search-path-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const temporaryRoots: string[] = [];

function setupFileStore(): {
  databasePath: string;
  projectRoot: string;
  store: WorkIntelligenceStore;
  temporaryRoot: string;
} {
  const temporaryRoot = makeTemporaryDirectory("wi-recall-eval-test-");
  temporaryRoots.push(temporaryRoot);
  const databasePath = join(temporaryRoot, "source.sqlite");
  const projectRoot = join(temporaryRoot, "synthetic-project");
  mkdirSync(projectRoot);
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  const project = store.addProject("Synthetic recall project", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  return { databasePath, projectRoot, store, temporaryRoot };
}

function createRecallFixtures(
  store: WorkIntelligenceStore,
  projectRoot: string,
): { knowledgeId: string; sessionId: string } {
  const session = store.finalizeSession({
    projectRoot,
    idempotencyKey: "recall-evaluation-session",
    title: "Aurora moss relay calibration",
    summary: "Validated the aurora moss irrigation relay startup calibration after a cold restart.",
    workSummary: {
      outcomes: ["Verified stable startup calibration."],
      scope: ["src/relay.ts"],
      decisions: [],
      verification: ["Synthetic relay restart passed."],
      nextSteps: [],
    },
    changedFiles: ["src/relay.ts"],
    verification: { status: "passed" },
  });
  if (session.outcome !== "finalized") throw new Error("Expected the synthetic Session to finalize.");
  const knowledge = store.recordKnowledge(
    {
      projectRoot,
      idempotencyKey: "recall-evaluation-knowledge",
      kind: "gotcha",
      title: "Aurora moss relay restart drift",
      body: "After restart, verify the aurora moss relay before repeating calibration.",
    },
    "agent",
  );
  if (knowledge.outcome !== "knowledge_recorded") throw new Error("Expected synthetic Knowledge to be recorded.");
  return { sessionId: session.session.id, knowledgeId: knowledge.knowledge.id };
}

function readDatabaseState(databasePath: string): Record<string, unknown> {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return {
      sessions: database.prepare("SELECT id, title, summary FROM sessions ORDER BY id").all(),
      knowledge: database.prepare("SELECT id, title, body FROM knowledge ORDER BY id").all(),
      searchChunks: indexedChunks(database),
      searchIndex: database.prepare("SELECT * FROM projection_state ORDER BY name").all(),
      queued: database.prepare("SELECT * FROM record_changes ORDER BY entity_type, entity_id").all(),
      searchPaths: searchPathRows(database),
      ftsRows: database.prepare("SELECT rowid, tokens FROM search_fts ORDER BY rowid").all(),
    };
  } finally {
    database.close();
  }
}

afterEach(() => {
  for (const store of stores.splice(0).reverse()) store.close();
  for (const root of temporaryRoots.splice(0).reverse()) rmSync(root, { recursive: true, force: true });
});

describe("recall evaluator", () => {
  it("runs recall and context through MCP using a read-only source snapshot and keeps WAL/index state unchanged", async () => {
    const { databasePath, projectRoot, store, temporaryRoot } = setupFileStore();
    const { knowledgeId, sessionId } = createRecallFixtures(store, projectRoot);
    const scratchParent = join(temporaryRoot, "scratch");
    mkdirSync(scratchParent);

    const beforeState = readDatabaseState(databasePath);
    const beforeDatabase = readFileSync(databasePath);
    const walPath = `${databasePath}-wal`;
    expect(existsSync(walPath)).toBe(true);
    const beforeWal = readFileSync(walPath);
    const queued = beforeState.queued as Array<{ entity_type: string; entity_id: string }>;
    expect(queued).toContainEqual(expect.objectContaining({ entity_type: "session", entity_id: sessionId }));
    expect(queued).toContainEqual(expect.objectContaining({ entity_type: "knowledge", entity_id: knowledgeId }));
    expect(beforeState.searchChunks).toEqual([]);

    const questions = parseRecallEvaluationQuestions([
      {
        id: "recall-positive",
        mode: "recall",
        query: "aurora moss relay",
        projectRoot,
        expectedIds: [sessionId, knowledgeId],
        expectedConfidence: "high",
      },
      {
        id: "context-positive",
        mode: "context",
        query: "aurora moss relay",
        projectRoot,
        expectedIds: [sessionId, knowledgeId],
      },
      {
        id: "no-hit",
        mode: "recall",
        query: "lunar glass metronome",
        projectRoot,
        expectedNoHit: true,
        expectedConfidence: "none",
      },
      {
        id: "context-no-hit",
        mode: "context",
        query: "lunar glass metronome",
        projectRoot,
        expectedNoHit: true,
        expectedConfidence: "none",
      },
    ]);
    const report = await evaluateRecallQuestions(databasePath, questions, { temporaryParent: scratchParent });

    expect(report.passed).toBe(true);
    expect(report.metrics.recall).toMatchObject({
      positiveQuestions: 1,
      hitAt1: { hits: 1, total: 1 },
      hitAt5: { hits: 1, total: 1 },
    });
    expect(report.metrics.context).toMatchObject({
      positiveQuestions: 1,
      hitAt1: { hits: 1, total: 1 },
      hitAt5: { hits: 1, total: 1 },
    });
    expect(report.questions[0]).toMatchObject({
      id: "recall-positive",
      confidence: "high",
      confidenceMatchesExpectation: true,
    });
    expect(report.questions[0]?.expectedIdRanks.map((item) => item.id)).toEqual([sessionId, knowledgeId]);
    expect(report.questions[1]?.confidenceMatchesExpectation).toBeNull();
    expect(report.questions[1]?.expectedIdRanks.map((item) => item.id)).toEqual([sessionId, knowledgeId]);
    expect(report.questions[2]).toMatchObject({ confidence: "none", expectedNoHit: true, passed: true });
    expect(report.questions[2]?.returnedHitCount).toBe(0);
    expect(report.questions[3]).toMatchObject({
      confidence: "none",
      expectedNoHit: true,
      returnedHitCount: 0,
      passed: true,
    });
    expect(report.metrics.context.expectedNoHitQuestions).toBe(1);
    expect(report.expectedNoHitWithHighConfidence).toEqual([]);
    expect(report.questions.every((question) => question.responseChars > 0 && question.elapsedMs >= 0)).toBe(true);
    expect(readdirSync(scratchParent)).toEqual([]);

    expect(readDatabaseState(databasePath)).toEqual(beforeState);
    expect(readFileSync(databasePath)).toEqual(beforeDatabase);
    expect(readFileSync(walPath)).toEqual(beforeWal);
  }, 30_000);

  it("refuses on a Node.js below the minimum before opening, copying or creating anything", async () => {
    const { databasePath, store, temporaryRoot } = setupFileStore();
    store.close();
    stores.splice(stores.indexOf(store), 1);
    const scratchParent = join(temporaryRoot, "evaluation-temp");
    mkdirSync(scratchParent);
    const listing = (directory: string) =>
      readdirSync(directory, { recursive: true, withFileTypes: true })
        .map((entry) => {
          const path = join(entry.parentPath, entry.name);
          return entry.isDirectory() ? `${path}/` : `${path}:${statSync(path).size}:${statSync(path).mtimeMs}`;
        })
        .sort();
    const before = listing(temporaryRoot);
    const runningVersion = process.versions.node;
    Object.defineProperty(process.versions, "node", { value: "24.22.2", configurable: true, enumerable: true });
    try {
      await expect(
        evaluateRecallQuestions(
          databasePath,
          parseRecallEvaluationQuestions([{ mode: "recall", query: "relay", expectedNoHit: true }]),
          {
            temporaryParent: scratchParent,
          },
        ),
      ).rejects.toMatchObject({ code: "NODE_SQLITE_UNSUPPORTED" });
    } finally {
      Object.defineProperty(process.versions, "node", { value: runningVersion, configurable: true, enumerable: true });
    }
    // No -wal or -shm next to the source and no snapshot folder.
    expect(listing(temporaryRoot)).toEqual(before);
  });

  // File-backed snapshot setup can exceed Vitest's default 5 seconds under Windows coverage.
  it("fails a no-hit question when a strong MCP match exists and reports the false positive", async () => {
    const { databasePath, projectRoot, store } = setupFileStore();
    createRecallFixtures(store, projectRoot);
    const questions = parseRecallEvaluationQuestions([
      {
        id: "false-positive",
        mode: "recall",
        query: "aurora moss relay",
        projectRoot,
        expectedNoHit: true,
      },
    ]);

    const report = await evaluateRecallQuestions(databasePath, questions);

    expect(report.passed).toBe(false);
    expect(report.questions[0]).toMatchObject({
      confidence: "high",
      expectedNoHit: true,
      unexpectedHits: true,
      unexpectedHighConfidenceNoHit: true,
      passed: false,
    });
    expect(report.questions[0]?.returnedHitCount).toBeGreaterThan(0);
    expect(report.expectedNoHitWithHighConfidence).toHaveLength(1);
    expect(report.expectedNoHitWithHits).toEqual([
      expect.objectContaining({ id: "false-positive", mode: "recall", returnedHitCount: expect.any(Number) }),
    ]);
  }, 30_000);

  it("does not count a skipped untracked project as an expected no-hit", async () => {
    const { databasePath, temporaryRoot, store } = setupFileStore();
    const untrackedRoot = join(temporaryRoot, "untracked-project");
    mkdirSync(untrackedRoot);
    store.addProject("Untracked fixture", untrackedRoot);
    const questions = parseRecallEvaluationQuestions([
      {
        id: "untracked-scope",
        mode: "recall",
        query: "aurora moss relay",
        projectRoot: untrackedRoot,
        expectedNoHit: true,
      },
    ]);

    const report = await evaluateRecallQuestions(databasePath, questions);

    expect(report.passed).toBe(false);
    expect(report.questions[0]).toMatchObject({ status: "skipped", passed: false, expectedNoHit: true });
    expect(report.metrics.recall).toMatchObject({ expectedNoHitQuestions: 0, skippedQuestions: 1 });
  });

  it("snapshots through node:sqlite backup() without changing the source or omitting WAL records", async () => {
    const { databasePath, projectRoot, store, temporaryRoot } = setupFileStore();
    const { knowledgeId, sessionId } = createRecallFixtures(store, projectRoot);
    const scratchPath = join(temporaryRoot, "snapshot.sqlite");
    const beforeState = readDatabaseState(databasePath);
    const beforeDatabase = readFileSync(databasePath);
    const walPath = `${databasePath}-wal`;
    const beforeWal = readFileSync(walPath);

    await createReadOnlySnapshot(databasePath, scratchPath);

    expect(readDatabaseState(databasePath)).toEqual(beforeState);
    expect(readFileSync(databasePath)).toEqual(beforeDatabase);
    expect(readFileSync(walPath)).toEqual(beforeWal);
    const snapshotState = readDatabaseState(scratchPath);
    expect(snapshotState.sessions).toContainEqual(expect.objectContaining({ id: sessionId }));
    expect(snapshotState.knowledge).toContainEqual(expect.objectContaining({ id: knowledgeId }));
    expect(snapshotState.queued).toEqual(beforeState.queued);
    expect(snapshotState.searchIndex).toEqual(beforeState.searchIndex);
    if (process.platform !== "win32") expect(statSync(scratchPath).mode & 0o077).toBe(0);
  }, 30_000);

  it("rejects invalid dates, context date filters, duplicate ids, and oversized question sets", () => {
    expect(() =>
      parseRecallEvaluationQuestions([
        { mode: "recall", query: "test", from: "2026-02-30", expectedIds: ["session-1"] },
      ]),
    ).toThrow();
    expect(() =>
      parseRecallEvaluationQuestions([
        { mode: "context", query: "test", from: "2026-02-28", expectedIds: ["session-1"] },
      ]),
    ).toThrow();
    expect(() =>
      parseRecallEvaluationQuestions([
        { id: "same", mode: "recall", query: "test", expectedIds: ["session-1"] },
        { id: "same", mode: "recall", query: "test", expectedIds: ["session-2"] },
      ]),
    ).toThrow("Duplicate question id");
    expect(() =>
      parseRecallEvaluationQuestions(
        Array.from({ length: 201 }, () => ({
          mode: "recall",
          query: "test",
          expectedIds: ["session-1"],
        })),
      ),
    ).toThrow();
  });
});
