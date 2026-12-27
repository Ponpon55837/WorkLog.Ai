import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  MAX_STORED_APPLIES_TO_ENTRIES,
  MAX_STORED_APPLIES_TO_ENTRY_LENGTH,
  PROJECT_DATA_TABLES,
  type ProjectDataExport,
} from "../../packages/core/src/index.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { redactRow } from "../../packages/storage/src/project-data-export.js";
import { importedForm } from "../../packages/storage/src/project-data-stored-lists.js";
import { buildProjections } from "../helpers/build-projections.js";
import { seedReportPresentation } from "../helpers/report-presentation-fixture.js";
import { UNSETTLED } from "./fixtures/unsettled-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

// #659 mcp-a round 5 (red team a4 L1, advice-p1-closeout 1.1): an import stores each appliesTo and changed-files list in
// one spelling, JSON.stringify of its parsed array, after redaction. Round 6 (red team a5): an import refuses a stored
// value only by a bound no write of any version exceeds, so it checks appliesTo's structure after redaction and never
// refuses changed files, which a metadata merge grows with no total. Synthetic data only; a fixed root keeps every count
// the same on every machine.

const ROOT = resolve("/wi-fixture/stored-lists");
// Core's APPLIES_TO_BOUND and CHANGED_FILES_BOUND, written out so this file also runs
// on c45a589e, where neither is in core (project-data-stored-lists.test.ts uses the constants themselves).
const APPLIES_TO_BOUND = MAX_STORED_APPLIES_TO_ENTRIES * (6 * MAX_STORED_APPLIES_TO_ENTRY_LENGTH + 3) + 2;
const CHANGED_FILES_BOUND = 200 * (6 * 1_000 + 3) + 2;
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

interface Source {
  bundle: ProjectDataExport;
  knowledgeId: string;
  candidateId: string;
  sessionId: string;
}

function open(): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
}

function source(): Source {
  const { store } = open();
  const project = store.addProject("Synthetic stored lists", ROOT);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({
    projectRoot: ROOT,
    idempotencyKey: "session",
    title: "Synthetic lease change",
    summary: "Synthetic.",
    completedAt: "2031-03-01T00:00:00.000Z",
    workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
  });
  if (finalized.outcome !== "finalized") throw new Error("Expected a Session.");
  const recorded = store.recordKnowledge({
    projectRoot: ROOT,
    idempotencyKey: "knowledge",
    kind: "gotcha",
    title: "Synthetic lease rule",
    body: "Synthetic.",
    appliesTo: ["src/a.ts"],
  });
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
  const request = store.requestKnowledgeCandidates(ROOT);
  if (request.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
  const submitted = store.submitKnowledgeCandidates({
    requestId: request.request.id,
    candidates: [
      {
        sourceSessionId: request.request.sourceSessionIds![0]!,
        kind: "gotcha",
        title: "Synthetic candidate",
        body: "Synthetic.",
        rationale: "Synthetic.",
        appliesTo: ["src/a.ts"],
      },
    ],
  });
  if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Expected a candidate.");
  return {
    bundle: store.exportProjectData({ type: "project", projectId: project.id }),
    knowledgeId: recorded.knowledge.id,
    candidateId: submitted.candidates[0]!.id,
    sessionId: finalized.session.id,
  };
}

function withValue(bundle: ProjectDataExport, table: string, column: string, text: string): ProjectDataExport {
  const copy = structuredClone(bundle);
  const rows = (copy.tables as unknown as Record<string, Array<Record<string, unknown>>>)[table]!;
  expect(rows).toHaveLength(1);
  rows[0]![column] = text;
  return copy;
}

/** The same list spelled with whitespace before the closing bracket, `chars` characters in all. */
function padded(list: string[], chars: number): string {
  const compact = JSON.stringify(list);
  return `${compact.slice(0, -1)}${" ".repeat(chars - compact.length)}]`;
}

/** A stored text as an assertion shows it: a long one by length and digest, as a diff of megabytes never finishes. */
function spelling(text: string): string {
  if (text.length <= 64) return text;
  return `${text.length} characters, sha256 ${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
}

function storedText(db: DatabaseSync, table: string, column: string): string {
  return (db.prepare(`SELECT ${column} AS value FROM ${table}`).get() as { value: string }).value;
}

function maxStoredBytes(db: DatabaseSync): number {
  return (
    db
      .prepare(
        `SELECT MAX(bytes) AS bytes FROM (
           SELECT octet_length(applies_to_json) AS bytes FROM knowledge
           UNION ALL SELECT octet_length(applies_to_json) FROM knowledge_candidates)`,
      )
      .get() as { bytes: number }
  ).bytes;
}

/** 1,300 paths of about 1,000 characters: above the changed-files read bound. */
const LONG_CHANGED_FILES = Array.from({ length: 1_300 }, (_, index) => `src/m${index}/${"y".repeat(990)}.ts`);

function exportAll(store: WorkIntelligenceStore): ProjectDataExport {
  return store.exportProjectData({ type: "all" });
}

/** An export without its time, scope and project status (an import adds projects paused), to compare data. */
function comparableBundle(bundle: ProjectDataExport): unknown {
  const { exportedAt: _exportedAt, scope: _scope, ...rest } = structuredClone(bundle);
  for (const project of rest.tables.projects as Array<{ status?: string }>) delete project.status;
  return rest;
}

function comparable(store: WorkIntelligenceStore): unknown {
  return comparableBundle(exportAll(store));
}

/**
 * The shape of a v1.7.28 export (red team a5, S/rt5-files/v1728-merge-short.json, generated here byte for byte): one
 * Session finalized with `src/a.ts`, then 70 metadata merges of 200 paths each, 14,001 paths and 1,495,702 bytes.
 */
function v1728MergeShort(): ProjectDataExport {
  const projectId = "dcc66f25-5f79-4661-ae37-719cd1ac78da";
  const sessionId = "d5ea9917-ab81-421f-9735-5f59a8fe8040";
  const paths = ["src/a.ts"];
  for (let round = 0; round < 70; round += 1)
    for (let index = 0; index < 200; index += 1) paths.push(`src/m${round * 1_000 + index}/${"y".repeat(90)}.ts`);
  const tables: Record<string, unknown[]> = Object.fromEntries(
    PROJECT_DATA_TABLES.filter((table) => table !== "report_summary_replacements").map((table) => [table, []]),
  );
  tables.projects = [
    {
      id: projectId,
      name: "rt5",
      root_path: "/wi-fixture/rt5-changed-files",
      status: "tracked",
      created_at: "2026-12-05T05:01:19.882Z",
      updated_at: "2026-12-05T05:01:23.236Z",
      last_ingested_at: "2026-12-05T05:01:19.885Z",
      repository_url: null,
    },
  ];
  tables.sessions = [
    {
      id: sessionId,
      project_id: projectId,
      external_session_id: null,
      idempotency_key: "s",
      title: "t",
      summary: "s.",
      work_summary_json: JSON.stringify({
        outcomes: ["o"],
        scope: ["src"],
        decisions: [],
        verification: [],
        nextSteps: [],
      }),
      status: "finalized",
      execution_status: "completed",
      completed_at: "2031-03-01T00:00:00.000Z",
      created_at: "2026-12-05T05:01:19.885Z",
      commit_sha: null,
      git_branch: null,
      changed_files_json: JSON.stringify(paths),
      changed_files_provenance_json: JSON.stringify(paths.map((path) => ({ path, sources: ["agent"] }))),
      changed_file_changes_json: "[]",
      changed_files_confirmed: 1,
      redaction_count: 0,
      verification_json: JSON.stringify({ status: "passed" }),
      voided_at: null,
      void_reason: null,
      started_at: null,
      updated_at: "2026-12-05T05:01:23.236Z",
      content_updated_at: "2026-12-05T05:01:23.236Z",
      agent_client: null,
      agent_model: null,
    },
  ];
  tables.work_events = [
    {
      id: "1c25c7ba-d6ea-4976-9587-cfcd90b49fab",
      session_id: sessionId,
      type: "finalized",
      summary: "Session finalized after closing handoff.",
      details_json: null,
      occurred_at: "2031-03-01T00:00:00.000Z",
    },
  ];
  return {
    format: "work-intelligence-export",
    formatVersion: 1,
    schemaVersion: 46,
    exportedAt: "2026-12-05T05:01:23.281Z",
    scope: { type: "project", projectId },
    tables,
  } as unknown as ProjectDataExport;
}

/**
 * Secret-like fragments and a seeded generator joining them, from the round 6 invariants advice (S/adv-mcp6-probe/p2.mjs):
 * token prefixes, connection-string parts, keywords, quotes, separators and existing markers.
 */
function fragments(seed: number) {
  const body = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
  const pieces = [
    ...["ghp_", "sk-ant-", "sk-", "xoxb-", "AIza", "ya29.", "GOCSPX-", "sk_live_", "glpat-", "npm_", "hf_"].map(
      (prefix) => prefix + body,
    ),
    "AKIA" + "1234567890ABCDEF",
    "A".repeat(20) + "b".repeat(20),
    "aws_secret_access_key",
    "eyJ" + "a".repeat(10),
    "." + "b".repeat(10),
    "SK" + "0a".repeat(16),
    "SG." + body.slice(0, 16),
    "-----BEGIN PRIVATE KEY-----",
    "-----END PRIVATE KEY-----",
    "PuTTY-User-Key-File-2:",
    "Private-MAC: 0af3",
    "hooks.slack.com/services/T00/B00/abcdefgh12",
    ...["://", "a://", "postgres://user:", "u:", "@host", "@h/", "abcdefgh", "abcdef", "p4ssw0rdX"],
    ...["password", "pwd", "secret", "token", "api_key", "apikey", "accessKey", "credentials", "authorization"],
    ...["Authorization: Bearer ", "bearer ", "cookie", "Cookie: ", "sid=abc", "AccountKey=", "?key=", "&token="],
    ...["?access_token=", "=", ":", " = ", '"', "'", "`", "\\", " ", "\n", "\t", ",", ";", "}", "{", "]", "[", "/"],
    ...["<private>", "</private>", "[REDACTED:", "[REDACTED:environment_secret]", "[REDACTED:private_block]"],
    ...["${VAR}", "getToken(session)", "changeme", "12345678", "中文", "，"],
  ];
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  const text = (most: number) => {
    let value = "";
    for (let count = 1 + Math.floor(random() * most); count > 0; count -= 1)
      value += pieces[Math.floor(random() * pieces.length)];
    return value;
  };
  return { random, text };
}

function readsFind(store: WorkIntelligenceStore, id: string) {
  const history = store.getFileHistory({ projectRoot: ROOT, paths: ["src/a.ts"] });
  const context = store.getContext(ROOT, { paths: ["src/a.ts"] });
  const recall = store.recall({ projectRoot: ROOT, paths: ["src/a.ts"], limit: 8 });
  if (history.outcome !== "file_history") throw new Error("Expected file history.");
  if (context.outcome !== "context") throw new Error("Expected context.");
  if (recall.outcome !== "recall") throw new Error("Expected recall.");
  return {
    fileHistory: { found: history.knowledge.some((item) => item.id === id), completeness: history.completeness },
    context: { found: JSON.stringify(context).includes(id), completeness: context.completeness },
    recall: { found: recall.hits.some((hit) => hit.id === id), completeness: recall.completeness },
  };
}

// The external red team's shape: one entry and legal whitespace. Their 2,457,914-byte file is above the 2,000,000-character
// value limit and refused before this step, so the largest such file an import takes is used: 1,999,000 bytes.
const ONE_ENTRY_PADDED = padded(["src/a.ts"], 1_999_000);
// Red team a4 PD2: 99 entries of 4,096 three-byte characters plus whitespace, 1,999,000 characters, 2,810,008 bytes.
const PD2_ENTRIES = ["src/a.ts", ...Array.from({ length: 99 }, () => "中".repeat(MAX_STORED_APPLIES_TO_ENTRY_LENGTH))];
const PD2 = padded(PD2_ENTRIES, 1_999_000);

describe("an import stores each appliesTo list in one spelling (#659 mcp-a round 5)", () => {
  it("T1/T11: stores a one-entry list padded with whitespace as its 12 bytes, and every read finds it", () => {
    const { bundle, knowledgeId } = source();
    for (const path of IMPORT_PATHS) {
      const { store, db } = open();
      const file = withValue(
        withValue(bundle, "knowledge", "applies_to_json", ONE_ENTRY_PADDED),
        "knowledge_candidates",
        "applies_to_json",
        ONE_ENTRY_PADDED,
      );
      importThrough(path, store, file);
      expect(spelling(storedText(db, "knowledge", "applies_to_json")), path).toBe(spelling('["src/a.ts"]'));
      expect(spelling(storedText(db, "knowledge_candidates", "applies_to_json")), path).toBe(spelling('["src/a.ts"]'));
      store.updateProject(store.listProjects()[0]!.id, { status: "tracked" });
      for (const [read, result] of Object.entries(readsFind(store, knowledgeId))) {
        expect(result.found, `${path} ${read}`).toBe(true);
        expect(result.completeness, `${path} ${read}`).toEqual({ state: "complete" });
      }
    }
  });

  it("T2/T3/T9/T11: stores red team PD2 compactly on both import paths, byte for byte the same, under the bound", () => {
    expect(Buffer.byteLength(PD2)).toBe(2_810_008);
    const compact = JSON.stringify(PD2_ENTRIES);
    expect(Buffer.byteLength(compact)).toBeLessThanOrEqual(APPLIES_TO_BOUND);
    const { bundle } = source();
    const file = withValue(
      withValue(bundle, "knowledge", "applies_to_json", PD2),
      "knowledge_candidates",
      "applies_to_json",
      PD2,
    );
    const stored: string[] = [];
    for (const path of IMPORT_PATHS) {
      const { store, db } = open();
      importThrough(path, store, file);
      expect(spelling(storedText(db, "knowledge", "applies_to_json")), path).toBe(spelling(compact));
      expect(spelling(storedText(db, "knowledge_candidates", "applies_to_json")), path).toBe(spelling(compact));
      expect(maxStoredBytes(db), path).toBe(Buffer.byteLength(compact));
      stored.push(storedText(db, "knowledge", "applies_to_json"));
      store.updateProject(store.listProjects()[0]!.id, { status: "tracked" });
      const history = store.getFileHistory({ projectRoot: ROOT, paths: ["src/a.ts"] });
      expect(history, path).toMatchObject({ completeness: { state: "complete" } });
    }
    expect(spelling(stored[0]!)).toBe(spelling(stored[1]!));
  });

  it("T3: the streamed and the whole-file import give the same source digest for a padded list", () => {
    const { bundle } = source();
    const file = withValue(bundle, "knowledge", "applies_to_json", PD2);
    const audits = IMPORT_PATHS.map((path) => {
      const { store, db } = open();
      importThrough(path, store, file);
      return (db.prepare("SELECT source_digest AS digest FROM project_data_import_audits").get() as { digest: string })
        .digest;
    });
    expect(audits[0]).toBe(audits[1]);
  });

  it("T4: importing the same padded file again skips every row and changes nothing", () => {
    const { bundle } = source();
    const file = withValue(bundle, "knowledge", "applies_to_json", ONE_ENTRY_PADDED);
    for (const path of IMPORT_PATHS) {
      const { store } = open();
      importThrough(path, store, file);
      const revision = store.getChangeToken().dataRevision;
      const again = importThrough(path, store, file);
      expect(again.changed, path).toBe(false);
      expect(again.skipped.knowledge, path).toBe(1);
      expect(
        Object.values(again.conflicts).reduce((total, count) => total + count, 0),
        path,
      ).toBe(0);
      expect(store.getChangeToken().dataRevision, path).toBe(revision);
    }
  });

  it("T5/T11: a local row and an imported row that differ only in whitespace are the same row, both ways", () => {
    const { bundle } = source();
    for (const path of IMPORT_PATHS) {
      for (const table of ["knowledge", "knowledge_candidates"] as const) {
        // Local padded (a hand edit or an older import), file compact.
        const first = open();
        importThrough(path, first.store, bundle);
        const localPadded = padded(["src/a.ts"], 4_000);
        first.db.prepare(`UPDATE ${table} SET applies_to_json = ?`).run(localPadded);
        const compactFile = importThrough(path, first.store, bundle);
        expect(compactFile.conflicts[table], `${path} ${table} local padded`).toBe(0);
        expect(compactFile.skipped[table], `${path} ${table} local padded`).toBe(1);
        expect(spelling(storedText(first.db, table, "applies_to_json"))).toBe(spelling(localPadded));
        // Local compact, file padded.
        const second = open();
        importThrough(path, second.store, bundle);
        const paddedFile = importThrough(path, second.store, withValue(bundle, table, "applies_to_json", localPadded));
        expect(paddedFile.conflicts[table], `${path} ${table} file padded`).toBe(0);
        expect(paddedFile.skipped[table], `${path} ${table} file padded`).toBe(1);
        expect(spelling(storedText(second.db, table, "applies_to_json"))).toBe(spelling('["src/a.ts"]'));
      }
    }
  });

  it("T7: keeps each entry's value, order and repeats", () => {
    const { bundle } = source();
    for (const path of IMPORT_PATHS) {
      const { store, db } = open();
      importThrough(path, store, withValue(bundle, "knowledge", "applies_to_json", '[ "b" ,\n "a", "b" ]'));
      expect(spelling(storedText(db, "knowledge", "applies_to_json")), path).toBe(spelling('["b","a","b"]'));
    }
  });

  it("T12: stores `[ ]` and `[]` with a newline as `[]`, which the appliesTo scans skip", () => {
    const { bundle } = source();
    for (const empty of ["[ ]", "[]\n"]) {
      for (const path of IMPORT_PATHS) {
        const { store, db } = open();
        importThrough(path, store, withValue(bundle, "knowledge", "applies_to_json", empty));
        expect(storedText(db, "knowledge", "applies_to_json"), `${path} ${JSON.stringify(empty)}`).toBe("[]");
        store.updateProject(store.listProjects()[0]!.id, { status: "tracked" });
        const history = store.getFileHistory({ projectRoot: ROOT, paths: ["src/zz.ts"] });
        if (history.outcome !== "file_history") throw new Error("Expected file history.");
        expect(history.completeness).toEqual({ state: "complete" });
      }
    }
  });

  it("T10: leaves an existing row above the bound alone, refuses its own copy and still exports it", () => {
    const { bundle, knowledgeId } = source();
    const { store, db } = open();
    importThrough("bundle", store, bundle);
    const huge = JSON.stringify(["src/a.ts", "x".repeat(2_500_000)]);
    db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(huge, knowledgeId);
    // An unrelated file: the row stays as it is.
    const unrelated = structuredClone(bundle);
    (unrelated.tables.knowledge as unknown[]).length = 0;
    (unrelated.tables.knowledge_audit as unknown[]).length = 0;
    importThrough("bundle", store, unrelated);
    expect(spelling(storedText(db, "knowledge", "applies_to_json"))).toBe(spelling(huge));
    const project = store.listProjects()[0]!;
    const exported = store.exportProjectData({ type: "project", projectId: project.id });
    expect(spelling((exported.tables.knowledge[0] as { applies_to_json: string }).applies_to_json)).toBe(
      spelling(huge),
    );
    // Its own export is refused and writes nothing: here by the 2,000,000-character value limit. No list within the
    // structural bound is above the byte bound (project-data-stored-lists.test.ts), so a hand edit is the only source.
    for (const path of IMPORT_PATHS) {
      const fresh = open();
      expect(() => importThrough(path, fresh.store, exported), path).toThrow(
        /tables\.knowledge\[0\]\.applies_to_json 超過每個值 2,000,000 字元的大小上限/,
      );
      expect(fresh.store.listProjects(), path).toEqual([]);
    }
    store.updateProject(project.id, { status: "tracked" });
    const history = store.getFileHistory({ projectRoot: ROOT, paths: ["src/a.ts"] });
    expect(history).toMatchObject({
      completeness: { state: "pending", projection: "session_paths", reason: "skipped" },
    });
  });

  it("T8 (round 6, H-1): imports a Session's changed files above the read bound on both paths, as the file has them", () => {
    // The product writes such a list (a metadata merge adds with no total), so an import must never refuse it: the
    // bound is a read bound, not a bound on what is stored.
    const { bundle } = source();
    const files = JSON.stringify(Array.from({ length: 1_300 }, (_, index) => `src/m${index}/${"y".repeat(990)}.ts`));
    expect(Buffer.byteLength(files)).toBeGreaterThan(CHANGED_FILES_BOUND);
    const file = withValue(bundle, "sessions", "changed_files_json", files);
    const exports = IMPORT_PATHS.map((path) => {
      const { store, db } = open();
      importThrough(path, store, file);
      expect(spelling(storedText(db, "sessions", "changed_files_json")), path).toBe(spelling(files));
      return comparable(store);
    });
    expect(exports[0]).toEqual(exports[1]);
  });

  it("T8 (round 6, H-1): imports a v1.7.28 export whose merged changed files are above the read bound", () => {
    const file = v1728MergeShort();
    const sessionRow = file.tables.sessions[0] as { changed_files_json: string; changed_files_provenance_json: string };
    expect(Buffer.byteLength(sessionRow.changed_files_json)).toBe(1_495_702);
    expect(Buffer.byteLength(sessionRow.changed_files_json)).toBeGreaterThan(CHANGED_FILES_BOUND);
    const exports = IMPORT_PATHS.map((path) => {
      const { store, db } = open();
      const result = importThrough(path, store, file);
      expect(result.additions.sessions, path).toBe(1);
      expect(spelling(storedText(db, "sessions", "changed_files_json")), path).toBe(
        spelling(sessionRow.changed_files_json),
      );
      expect(spelling(storedText(db, "sessions", "changed_files_provenance_json")), path).toBe(
        spelling(sessionRow.changed_files_provenance_json),
      );
      return comparable(store);
    });
    expect(exports[0]).toEqual(exports[1]);
  });

  it("T8 (round 6, H-1): a list the product's merge wrote above the read bound exports and imports again", () => {
    const { store } = open();
    const project = store.addProject("Synthetic merged changes", ROOT);
    store.updateProject(project.id, { status: "tracked" });
    const finalized = store.finalizeSession({
      projectRoot: ROOT,
      idempotencyKey: "merged",
      title: "Synthetic merged change",
      summary: "Synthetic.",
      completedAt: "2031-03-01T00:00:00.000Z",
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected a Session.");
    for (let round = 0; round < 7; round += 1) {
      const updated = store.updateSessionMetadata({
        sessionId: finalized.session.id,
        changedFilesMode: "merge",
        changedFiles: Array.from({ length: 200 }, (_, index) => `src/m${round * 1_000 + index}/${"y".repeat(980)}.ts`),
      });
      expect(updated.outcome).toBe("updated");
    }
    const bundle = store.exportProjectData({ type: "project", projectId: project.id });
    const written = (bundle.tables.sessions[0] as { changed_files_json: string }).changed_files_json;
    expect(Buffer.byteLength(written)).toBeGreaterThan(CHANGED_FILES_BOUND);
    for (const path of IMPORT_PATHS) {
      const fresh = open();
      importThrough(path, fresh.store, bundle);
      expect(spelling(storedText(fresh.db, "sessions", "changed_files_json")), path).toBe(spelling(written));
      expect(comparable(fresh.store), path).toEqual(comparableBundle(bundle));
    }
  });

  it("M-1: refuses on the first import an appliesTo entry that redaction lengthens past 4,096 characters, by row", () => {
    // A 4,079-character entry is within the import bound, but redaction makes it 11,474 characters: the old import
    // stored it and then refused its own export. A non-empty database stays as it was (revision, audits, rows).
    // Red team a5 (4,079 characters, stored as 11,474) and V2 (999 characters a write takes, stored as 4,107). The
    // invariants advice's probe K (4,059 characters of `a://SK…@h/`) is gone: since #675 the masker stores it as 3,564.
    const entries = ["a://:abcdefgh@h ".repeat(255).slice(0, 4_079), 'cookie:="'.repeat(111)];
    expect(entries.map((entry) => entry.length)).toEqual([4_079, 999]);
    const { bundle } = source();
    for (const [entry, table] of entries.flatMap((entry) =>
      (["knowledge", "knowledge_candidates"] as const).map((table) => [entry, table] as const),
    )) {
      for (const path of IMPORT_PATHS) {
        const { store, db } = open();
        importThrough(path, store, bundle);
        const revision = store.getChangeToken().dataRevision;
        const audits = () =>
          (db.prepare("SELECT COUNT(*) AS n FROM project_data_import_audits").get() as { n: number }).n;
        const auditsBefore = audits();
        const changed = withValue(
          withValue(bundle, "knowledge", "title", "Synthetic changed title"),
          table,
          "applies_to_json",
          JSON.stringify(["src/a.ts", entry]),
        );
        expect(() => importThrough(path, store, changed), `${path} ${table}`).toThrow(
          new RegExp(`tables\\.${table}\\[0\\]\\.applies_to_json`),
        );
        expect(store.getChangeToken().dataRevision, `${path} ${table}`).toBe(revision);
        expect(audits(), `${path} ${table}`).toBe(auditsBefore);
        expect(storedText(db, "knowledge", "title"), `${path} ${table}`).toBe("Synthetic lease rule");
        expect(storedText(db, table, "applies_to_json"), `${path} ${table}`).toBe('["src/a.ts"]');
      }
    }
  });

  it("M-1 (round 7): refuses on the first import a value that redaction lengthens past 2,000,000 characters", () => {
    // Red team round 6 counterexample one: 1,998,000 characters are within the file's bound, redaction makes them
    // 8,214,000, and the old import stored them and then refused its own export. A non-empty database stays as it was.
    const value = 'cookie:="'.repeat(222_000);
    expect(value).toHaveLength(1_998_000);
    const { bundle } = source();
    for (const path of IMPORT_PATHS) {
      const { store, db } = open();
      importThrough(path, store, bundle);
      const revision = store.getChangeToken().dataRevision;
      const audits = () =>
        (db.prepare("SELECT COUNT(*) AS n FROM project_data_import_audits").get() as { n: number }).n;
      const auditsBefore = audits();
      const changed = withValue(withValue(bundle, "sessions", "summary", value), "sessions", "title", "Changed title");
      expect(() => importThrough(path, store, changed), path).toThrow(
        /tables\.sessions\[0\]\.summary 超過每個值 2,000,000 字元/,
      );
      expect(store.getChangeToken().dataRevision, path).toBe(revision);
      expect(audits(), path).toBe(auditsBefore);
      expect(storedText(db, "sessions", "title"), path).toBe("Synthetic lease change");
    }
  });

  it("M-1 (round 7): refuses on the first import a report presentation that redaction makes invalid", () => {
    // Red team round 6 counterexample two: a 297-character override title (the state allows 300) with a credential URL
    // becomes longer than 300 characters, the stored state fails its schema, and the report's layout would be
    // unreadable. Since #675 the masker shortens the GitLab-token URL of the red team's example, so the URL carries a
    // short password, which its marker lengthens by 29 characters. Built at run time so no scanner sees a credential.
    const url = `https://user:${["abcd", "efgh"].join("")}@gitlab.com/x.git`;
    const title = `${"t".repeat(297 - url.length - 1)} ${url}`;
    expect(title).toHaveLength(297);
    const state = { pinned: [], hidden: [], overrides: [{ section: "highlights", ordinal: 0, title, detail: "d" }] };
    const origin = open();
    const seeded = seedReportPresentation(origin.store, ROOT);
    origin.store.updateReportPresentation({
      summaryId: seeded.summary.id,
      expectedRevision: 0,
      state: { pinned: [], hidden: ["risks"], overrides: [] },
    });
    const bundle = withValue(
      origin.store.exportProjectData({ type: "project", projectId: seeded.project.id }),
      "report_presentations",
      "state_json",
      JSON.stringify(state),
    );
    for (const path of IMPORT_PATHS) {
      const { store, db } = open();
      expect(() => importThrough(path, store, bundle), path).toThrow(/tables\.report_presentations\[0\]\.state_json/);
      expect(db.prepare("SELECT COUNT(*) AS n FROM report_presentations").get(), path).toEqual({ n: 0 });
    }
  });

  it("refuses a Knowledge page whose sections no reader can use, and names the row", () => {
    const { store: origin } = open();
    const project = origin.addProject("Synthetic pages", ROOT);
    origin.updateProject(project.id, { status: "tracked" });
    const cited = origin.finalizeSession({
      projectRoot: ROOT,
      idempotencyKey: "cited",
      title: "Synthetic",
      summary: "Synthetic.",
      verification: { status: "passed" },
    });
    if (cited.outcome !== "finalized") throw new Error(cited.outcome);
    origin.requestKnowledgePageUpdate({ projectRoot: ROOT, slug: "architecture" });
    const saved = origin.saveKnowledgePage({
      projectRoot: ROOT,
      slug: "architecture",
      idempotencyKey: "page",
      sections: [{ heading: "Lamp", content: "It turns.", sourceSessionIds: [cited.session.id] }],
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
    const bundle = origin.exportProjectData({ type: "project", projectId: project.id });
    const section = { heading: "Lamp", content: "It turns.", sourceSessionIds: [cited.session.id] };
    const refused = [
      '{"heading":"Lamp"}',
      "null",
      "[null]",
      JSON.stringify([{ ...section, content: 7 }]),
      JSON.stringify([{ ...section, heading: undefined }]),
      JSON.stringify([{ ...section, sourceSessionIds: cited.session.id }]),
      JSON.stringify([{ ...section, sourceSessionIds: [null] }]),
    ];
    const taken = ["[]", JSON.stringify([{ ...section, content: "x".repeat(5_000) }])];
    for (const table of ["knowledge_pages", "knowledge_page_versions"]) {
      for (const path of IMPORT_PATHS) {
        for (const text of refused) {
          const { store, db } = open();
          expect(() => importThrough(path, store, withValue(bundle, table, "sections_json", text)), text).toThrow(
            new RegExp(`tables\\.${table}\\[0\\]\\.sections_json 不是有效的知識頁章節`),
          );
          expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_pages").get(), text).toEqual({ n: 0 });
        }
        for (const text of taken) {
          const { store, db } = open();
          importThrough(path, store, withValue(bundle, table, "sections_json", text));
          expect(storedText(db, table, "sections_json"), text).toBe(text);
        }
      }
    }
  });

  it("L-1: keeps a changed-files list with a non-string entry, spelled as JSON.stringify writes it", () => {
    const { bundle } = source();
    const text = '[1e2, 1.0, 12345678901234567890, "src/a.ts"]';
    for (const path of IMPORT_PATHS) {
      const { store, db } = open();
      importThrough(path, store, withValue(bundle, "sessions", "changed_files_json", text));
      expect(storedText(db, "sessions", "changed_files_json"), path).toBe('[100,1,12345678901234567000,"src/a.ts"]');
    }
  });

  it("round trip: every row an import stores exports and imports again to the same data", () => {
    const { bundle } = source();
    const credential = `src/${"pg://u:abcdefgh@h ".repeat(52)}`.slice(0, 1_000);
    const files = [
      withValue(bundle, "knowledge", "applies_to_json", padded(["src/a.ts", credential], 40_000)),
      withValue(bundle, "knowledge_candidates", "applies_to_json", JSON.stringify(PD2_ENTRIES)),
      withValue(bundle, "sessions", "changed_files_json", padded(LONG_CHANGED_FILES, 1_500_000)),
      withValue(bundle, "sessions", "changed_files_json", '[1e2, 12345678901234567890, {"a": 1}]'),
      v1728MergeShort(),
    ];
    for (const file of files) {
      for (const path of IMPORT_PATHS) {
        const first = open();
        importThrough(path, first.store, file);
        const exported = exportAll(first.store);
        for (const again of IMPORT_PATHS) {
          const second = open();
          importThrough(again, second.store, exported);
          expect(comparable(second.store), `${path} then ${again}`).toEqual(comparableBundle(exported));
        }
      }
    }
  }, 120_000);

  it("stores a Session's changed files padded past their byte bound compactly, so the staleness check reads them", () => {
    const { bundle } = source();
    const file = withValue(bundle, "sessions", "changed_files_json", padded(["src/a.ts"], 1_500_000));
    for (const path of IMPORT_PATHS) {
      const { store, db } = open();
      importThrough(path, store, file);
      expect(spelling(storedText(db, "sessions", "changed_files_json")), path).toBe(spelling('["src/a.ts"]'));
      store.updateProject(store.listProjects()[0]!.id, { status: "tracked" });
      buildProjections(store);
      const listed = store.searchKnowledge({ projectRoot: ROOT, limit: 10 });
      expect(listed, path).toMatchObject({ outcome: "knowledge" });
      expect(listed, path).not.toHaveProperty("completeness");
    }
  });

  it("stores a fixed point of redaction: the compact row masked once (round 6, #675)", () => {
    // Seeded lists of secret-like fragments (the round 6 invariants advice's generator). Before #675 redaction
    // sometimes changed its own output again and the import redacted until nothing changed; masking is now a fixed
    // point, so the import masks once, and masking what it stores once more (as every export does) gives the same row.
    const generate = fragments(659);
    const lists = [
      ...UNSETTLED,
      ...Array.from({ length: 20_000 }, () =>
        Array.from({ length: 1 + Math.floor(generate.random() * 3) }, () => generate.text(5)),
      ),
    ];
    for (const list of lists) {
      for (const table of ["knowledge", "knowledge_candidates"] as const) {
        const stored = importedForm(table, { applies_to_json: JSON.stringify(list) }).row;
        const again = redactRow(table, stored, redactArchitectureDiagramSource);
        expect(again.row, JSON.stringify(list)).toBe(stored);
        expect(again.redactions.total, JSON.stringify(list)).toBe(0);
      }
    }
  });

  it("round trip: seeded secret-like appliesTo lists that import export and import again to the same data", () => {
    const { bundle } = source();
    const generate = fragments(7);
    const lists = [
      ...UNSETTLED,
      // A GitLab-token-shaped URL (synthetic; built at run time so it is not a literal token in the source).
      [`https://${["glpat", "a1B2c3D4e5F6g7H8i9J0"].join("-")}@gitlab.com/x.git`, "src/a.ts"],
      ...Array.from({ length: 26 }, () =>
        Array.from({ length: 1 + Math.floor(generate.random() * 3) }, () => generate.text(5)),
      ),
    ];
    let imported = 0;
    let refused = 0;
    for (const [round, list] of lists.entries()) {
      const file = withValue(bundle, "knowledge", "applies_to_json", JSON.stringify(list));
      const path = IMPORT_PATHS[round % 2]!;
      const first = open();
      try {
        importThrough(path, first.store, file);
      } catch (error) {
        // Only a list beyond the structural bound after redaction is refused (none of these are).
        expect(String(error), JSON.stringify(list)).toMatch(/applies_to_json/);
        refused += 1;
        continue;
      }
      imported += 1;
      const exported = exportAll(first.store);
      const second = open();
      importThrough(IMPORT_PATHS[(round + 1) % 2]!, second.store, exported);
      expect(comparable(second.store), JSON.stringify(list)).toEqual(comparableBundle(exported));
    }
    expect([imported, refused]).toEqual([30, 0]);
  }, 120_000);

  it("T6: every write path already stores the one spelling, so compacting changes no list a write stored", () => {
    let state = 659;
    const random = () => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state / 2_147_483_648;
    };
    const pieces = [
      "src/",
      "a",
      "/",
      "*",
      "**",
      "?",
      "\u0001",
      "\ud800",
      "\u2028",
      "😀",
      "İ",
      "中",
      '"',
      "\\",
      "pg://u:abcdefgh@h ",
    ];
    const entry = () => {
      let text = "src/";
      for (let length = 1 + Math.floor(random() * 12); length > 0; length -= 1)
        text += pieces[Math.floor(random() * pieces.length)];
      return `${text}x`;
    };
    const list = () => Array.from({ length: 1 + Math.floor(random() * 5) }, entry);
    const { store, db } = open();
    const project = store.addProject("Synthetic spelling", ROOT);
    store.updateProject(project.id, { status: "tracked" });
    store.finalizeSession({
      projectRoot: ROOT,
      idempotencyKey: "spelling-session",
      title: "Synthetic",
      summary: "Synthetic.",
      completedAt: "2031-03-01T00:00:00.000Z",
      changedFiles: ["src/a.ts"],
    });
    for (let round = 0; round < 12; round += 1) {
      const recorded = store.recordKnowledge({
        projectRoot: ROOT,
        idempotencyKey: `record-${round}`,
        kind: "gotcha",
        title: `Synthetic rule ${round}`,
        body: "Synthetic.",
        appliesTo: list(),
      });
      if (recorded.outcome !== "knowledge_recorded") continue;
      store.updateKnowledge({ projectRoot: ROOT, knowledgeId: recorded.knowledge.id, appliesTo: list() });
      store.recordKnowledge({
        projectRoot: ROOT,
        idempotencyKey: `supersede-${round}`,
        kind: "gotcha",
        title: `Synthetic replacement ${round}`,
        body: "Synthetic.",
        appliesTo: list(),
        supersedesId: recorded.knowledge.id,
      });
    }
    const request = store.requestKnowledgeCandidates(ROOT);
    if (request.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
    const submitted = store.submitKnowledgeCandidates({
      requestId: request.request.id,
      candidates: Array.from({ length: 3 }, (_, index) => ({
        sourceSessionId: request.request.sourceSessionIds![0]!,
        kind: "gotcha" as const,
        title: `Synthetic candidate ${index}`,
        body: "Synthetic.",
        rationale: "Synthetic.",
        appliesTo: list(),
      })),
    });
    if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Expected candidates.");
    store.decideKnowledgeCandidate({
      candidateId: submitted.candidates[0]!.id,
      decision: "accept",
      edits: { appliesTo: list() },
    });
    store.decideKnowledgeCandidate({ candidateId: submitted.candidates[1]!.id, decision: "accept" });
    const stored = db
      .prepare(
        "SELECT applies_to_json AS value FROM knowledge UNION ALL SELECT applies_to_json FROM knowledge_candidates",
      )
      .all() as Array<{ value: string }>;
    expect(stored.length).toBeGreaterThan(20);
    for (const { value } of stored) expect(JSON.stringify(JSON.parse(value))).toBe(value);
    expect(stored.some(({ value }) => value.includes("REDACTED"))).toBe(true);
  });
});
