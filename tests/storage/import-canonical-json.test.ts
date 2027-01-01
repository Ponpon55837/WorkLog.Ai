import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_EXPORT_COLUMNS,
  PROJECT_DATA_CARRIED_TABLES,
  type ProjectDataExport,
  type ProjectDataRow,
} from "../../packages/core/src/index.js";
import { ProjectDataTransferError } from "../../packages/storage/src/index.js";
import { KNOWLEDGE_ANSWERS_SQL } from "../../packages/storage/src/knowledge-feedback.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { seedReportPresentation } from "../helpers/report-presentation-fixture.js";
import { IMPORT_PATHS, importInputThrough, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { seedProjectDataWorld } from "./project-data-world.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// #659: every JSON column is stored as `canon(v) = JSON.stringify(JSON.parse(v))`, so SQLite and `JSON.parse` read one
// value. Synthetic data only.

const directory = makeTemporaryDirectory("work-intelligence-canonical-json-");
const stores: WorkIntelligenceStore[] = [];
let world: ProjectDataExport;

const canon = (value: string): string => JSON.stringify(JSON.parse(value));

function open(path = ":memory:"): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return store;
}

const database = (store: WorkIntelligenceStore): DatabaseSync => (store as unknown as { db: DatabaseSync }).db;

/** The store after an import of the world with `edit` applied, its projects tracked. */
function imported(path: ImportPath, edit: (tables: ProjectDataExport["tables"]) => void): WorkIntelligenceStore {
  const bundle = structuredClone(world);
  edit(bundle.tables);
  const store = open();
  importThrough(path, store, bundle);
  for (const project of store.listProjects()) store.updateProject(project.id, { status: "tracked" });
  return store;
}

/** Every stored JSON text of the database that `canon` would write another way. */
function otherSpellings(store: WorkIntelligenceStore): string[] {
  return PROJECT_DATA_CARRIED_TABLES.flatMap((table) =>
    PROJECT_DATA_EXPORT_COLUMNS[table]
      .filter((column) => column.endsWith("_json"))
      .flatMap((column) =>
        (
          database(store)
            .prepare(`SELECT ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL`)
            .all() as Array<{ value: string }>
        )
          .filter(({ value }) => canon(value) !== value)
          .map(({ value }) => `${table}.${column}: ${value}`),
      ),
  );
}

const counts = (result: { additions: object; updates: object; conflicts: object }): number[] =>
  [result.additions, result.updates, result.conflicts].map(
    (table) => Object.values(table).filter((count) => Number(count) > 0).length,
  );

beforeAll(() => {
  const { store } = seedProjectDataWorld(directory);
  stores.push(store);
  world = store.exportProjectData(everyProject(store));
});

afterAll(() => {
  for (const store of stores) store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe.each(IMPORT_PATHS)("an import stores JSON in one spelling (%s)", (path) => {
  const spaced = (tables: ProjectDataExport["tables"]): void => {
    for (const table of PROJECT_DATA_CARRIED_TABLES)
      for (const row of tables[table] as ProjectDataRow[])
        for (const [column, value] of Object.entries(row))
          if (column.endsWith("_json") && typeof value === "string" && value !== "null")
            row[column] = JSON.stringify(JSON.parse(value), null, 2);
  };

  it("stores a respelled file as the file it was respelled from, and takes it again as nothing", () => {
    const plain = imported(path, () => {});
    const store = imported(path, spaced);
    expect(otherSpellings(store)).toEqual([]);
    const file = structuredClone(world);
    spaced(file.tables);
    for (const again of [importThrough(path, store, file), importThrough(path, store, world)])
      expect(counts(again)).toEqual([0, 0, 0]);
    const exported = store.exportProjectData(everyProject(store));
    // A fresh import leaves tracking off, so the projects' own tracking columns are not the file's.
    const other = open();
    importThrough(path, other, exported);
    const { projects: _exported, ...tables } = exported.tables;
    const { projects: _again, ...taken } = other.exportProjectData(everyProject(other)).tables;
    expect(taken).toEqual(tables);
    expect(exported.tables.sessions.map((row) => row.verification_json)).toEqual(
      plain.exportProjectData(everyProject(plain)).tables.sessions.map((row) => row.verification_json),
    );
  });

  it("keeps the last of a repeated key, for SQL as for JSON.parse", () => {
    const store = imported(path, (tables) => {
      for (const row of tables.sessions) {
        row.verification_json = '{"status":"passed","status":"failed","gaps":["a"],"gaps":[]}';
        row.work_summary_json = '{"nextSteps":["first"],"nextSteps":["last"]}';
      }
      // Masking rewrites this one after it is respelled, and what it writes is in the same spelling.
      tables.sessions[1]!.verification_json = '{ "status": "passed", "gaps": ["pg://u:abcdefgh@h"] }';
    });
    expect(otherSpellings(store)).toEqual([]);
    const id = String(world.tables.sessions[0]!.id);
    expect(store.getSessionById(String(world.tables.sessions[1]!.id))!.verification!.gaps![0]).not.toContain(
      "abcdefgh",
    );
    const session = store.getSessionById(id)!;
    expect(session.verification).toEqual({ status: "failed", gaps: [] });
    expect(session.workSummary?.nextSteps).toEqual(["last"]);
    for (const [verification, listed] of [
      ["failed", true],
      ["passed", false],
      ["partial", false],
    ] as const) {
      const page = store.listSessionsPage({ verification, limit: 100 });
      expect(
        page.items.some((item) => item.id === id),
        verification,
      ).toBe(listed);
    }
  });

  it("does not take a __proto__ key for the version", () => {
    const { schemaVersion, ...rest } = world;
    const text = JSON.stringify({ bundle: rest }).replace(
      '"bundle":{',
      `"bundle":{"__proto__":{"schemaVersion":${schemaVersion}},`,
    );
    const bundle = (JSON.parse(text) as { bundle: ProjectDataExport }).bundle;
    const store = open();
    expect(() => store.importProjectData(importInputThrough(path, bundle))).toThrow(
      expect.objectContaining({ constructor: ProjectDataTransferError, code: "invalid_input" }),
    );
    expect(store.listProjects()).toEqual([]);
  });
});

it("leaves every JSON value the product writes, through SQL too, in that spelling", () => {
  const { store, sessionIds } = seedProjectDataWorld(makeTemporaryDirectory("sql-", directory));
  stores.push(store);
  const found = store.searchKnowledge({ limit: 100 });
  if (found.outcome !== "knowledge") throw new Error("Expected the Knowledge");
  const root = store.listProjects()[0]!.rootPath;
  const id = found.items.find((item) => item.projectId === store.listProjects()[0]!.id)!.id;
  // Confirming after a contradiction writes `seen_json` with `json_group_array`; the doubt reads through `json_object`.
  store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "canon-doubt",
    title: "Fictional doubt",
    summary: "Fictional doubt.",
    contradictedKnowledgeIds: [id],
  });
  // The doubt is read as what `json_object` writes of the reports.
  const { review_json } = database(store)
    .prepare(`SELECT ${KNOWLEDGE_ANSWERS_SQL("k")} FROM knowledge AS k WHERE k.id = ?`)
    .get(id) as { review_json: string };
  expect(canon(review_json)).toBe(review_json);
  store.updateKnowledge({ projectRoot: root, knowledgeId: id, confirm: true }, "agent");
  expect(otherSpellings(store)).toEqual([]);
  expect(
    database(store).prepare("SELECT COUNT(*) AS n FROM knowledge_feedback WHERE seen_json IS NOT NULL").get(),
  ).not.toEqual({ n: 0 });
  store.setSessionVoid({ sessionId: sessionIds[0][2]!, voided: true, reason: "Fictional mistake." });
  store.deleteSession(sessionIds[0][2]!);
  expect(otherSpellings(store)).toEqual([]);
});

it("shows a report it saved after masking made its text longer than what a save takes", () => {
  const root = makeTemporaryDirectory("report-", directory);
  const store = open(join(root, "report.sqlite"));
  const { summary } = seedReportPresentation(store, root);
  const grows = "pg://u:abcdefgh@h ".repeat(400).slice(0, 7_990);
  const requested = store.createReportSynthesisRequest({ period: "week", date: "2026-09-10" });
  if (requested.outcome !== "report_synthesis_request") throw new Error("Missing synthetic request");
  store.getReportSynthesisContext({ requestId: requested.request.id });
  const saved = store.saveReportSummary({
    requestId: requested.request.id,
    title: "pg://u:abcdefgh@h ".repeat(16).slice(0, 300),
    executiveSummary: "Fictional.",
    themes: [],
    highlights: [{ title: "Fictional", detail: grows, sourceSessionIds: summary.sourceSessionIds }],
    verification: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: summary.sourceSessionIds,
    generatedByAgent: "fixture",
    promptVersion: "fixture-v1",
  });
  if (saved.outcome !== "report_summary_saved") throw new Error("Missing synthetic summary");
  expect(saved.summary.highlights[0]!.detail.length).toBeGreaterThan(8_000);
  expect(store.getReportPresentation(saved.summary.id).revision).toBe(0);
});
