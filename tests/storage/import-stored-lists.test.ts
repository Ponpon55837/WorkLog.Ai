import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  MAX_STORED_APPLIES_TO_ENTRIES,
  MAX_STORED_APPLIES_TO_ENTRY_LENGTH,
  type ProjectDataExport,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";

// #659 mcp-a round 5 (red team a4 L1, advice-p1-closeout 1.1): an import stores each appliesTo and changed-files list in
// one spelling, JSON.stringify of its parsed array, after redaction, and refuses a file whose list is still above the
// byte bound the reads load under. Synthetic data only; a fixed root keeps every count the same on every machine.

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
  const store = new WorkIntelligenceStore(":memory:");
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
      expect(JSON.stringify(history), path).not.toContain("knowledge.appliesToRowBytes");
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
    // Its own export is refused and writes nothing: here by the 2,000,000-character value limit, which no list within
    // the structural bound can pass while above the byte bound (see storedListIssue below and in T8).
    for (const path of IMPORT_PATHS) {
      const fresh = open();
      expect(() => importThrough(path, fresh.store, exported), path).toThrow(/2000000/);
      expect(fresh.store.listProjects(), path).toEqual([]);
    }
    store.updateProject(project.id, { status: "tracked" });
    const history = store.getFileHistory({ projectRoot: ROOT, paths: ["src/a.ts"] });
    expect(JSON.stringify(history)).toContain("knowledge.appliesToRowBytes");
  });

  it("T8: refuses a list above the bound after compaction, by path, and writes no row", () => {
    // Redaction cannot get an appliesTo list that far (measured at most 1,407,901 bytes from a 100 x 4,096 list, see
    // the round 5 report; project-data-stored-lists.test.ts checks the appliesTo bound itself), so the refusal is shown
    // on a Session's changed files, which have no structural import bound.
    const { bundle } = source();
    const files = JSON.stringify(Array.from({ length: 1_300 }, (_, index) => `src/m${index}/${"y".repeat(990)}.ts`));
    expect(Buffer.byteLength(files)).toBeGreaterThan(CHANGED_FILES_BOUND);
    for (const path of IMPORT_PATHS) {
      const { store, db } = open();
      expect(
        () => importThrough(path, store, withValue(bundle, "sessions", "changed_files_json", files)),
        path,
      ).toThrow(/tables\.sessions\[0\]\.changed_files_json/);
      for (const table of ["projects", "sessions", "knowledge"]) {
        expect((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n, `${path} ${table}`).toBe(0);
      }
    }
  });

  it("stores a Session's changed files padded past their byte bound compactly, so the staleness check reads them", () => {
    const { bundle, knowledgeId } = source();
    const file = withValue(bundle, "sessions", "changed_files_json", padded(["src/a.ts"], 1_500_000));
    for (const path of IMPORT_PATHS) {
      const { store, db } = open();
      importThrough(path, store, file);
      expect(spelling(storedText(db, "sessions", "changed_files_json")), path).toBe(spelling('["src/a.ts"]'));
      store.updateProject(store.listProjects()[0]!.id, { status: "tracked" });
      const listed = store.searchKnowledge({ projectRoot: ROOT, limit: 10 });
      if (listed.outcome !== "knowledge") throw new Error("Expected Knowledge.");
      const item = listed.items.find((candidate) => candidate.id === knowledgeId)!;
      expect(item.stalenessUnchecked, path).toBeUndefined();
    }
  });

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
