// Synthetic data for the write bounds tests. The oracle is written apart from the product's measure.
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { PROJECT_DATA_CARRIED_TABLES, PROJECT_DATA_FORMAT_VERSION } from "../../packages/core/src/index.js";
import type { ProjectDataExport, ProjectDataExportScope } from "../../packages/core/src/index.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { ExportMask, readProjectDataRows } from "../../packages/storage/src/project-data-export.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import type { Fixture } from "./repro-fixture.js";
import { everyProject } from "./every-project.js";

export const V = 2_000_000;
export const D = 100;
export const R = 33_554_432;

export const textOf = (unit: string, length: number) => unit.repeat(Math.ceil(length / unit.length)).slice(0, length);

export function nested(depth: number): Record<string, unknown> {
  let value: unknown = 1;
  for (let level = 1; level < depth; level += 1) value = level % 2 ? [value] : { n: value };
  return { n: value };
}

function oracleDepth(value: unknown): number {
  let deepest = 0;
  const stack: Array<[unknown, number]> = [[value, 0]];
  while (stack.length > 0) {
    const [one, depth] = stack.pop()!;
    if (typeof one !== "object" || one === null) continue;
    deepest = Math.max(deepest, depth + 1);
    for (const child of Object.values(one)) stack.push([child, depth + 1]);
  }
  return deepest;
}

/** Every limit the masked export of the database is over, as `table.column:limit`. */
export function oracle(bundle: ProjectDataExport): string[] {
  const over: string[] = [];
  for (const [table, rows] of Object.entries(bundle.tables))
    for (const row of rows as unknown as Array<Record<string, unknown>>) {
      for (const [column, value] of Object.entries(row)) {
        if (typeof value !== "string") continue;
        if (value.length > V) over.push(`${table}.${column}:length`);
        if (column.endsWith("_json") && oracleDepth(JSON.parse(value)) > D) over.push(`${table}.${column}:depth`);
      }
      const bytes = Buffer.byteLength(JSON.stringify(row));
      if (bytes > R) over.push(`${table}:bytes`);
      // The measure may be at most 32 bytes a column above the bytes: no history here lands in that band.
      else if (bytes > R - 32 * 30) throw new Error("ambiguous row");
    }
  return over.sort();
}

/** The masked rows of an export, also those for which the export itself is refused. */
export function maskedExport(f: Fixture, scope: ProjectDataExportScope = everyProject(f.store)): ProjectDataExport {
  const mask = new ExportMask(redactArchitectureDiagramSource);
  const { rows } = readProjectDataRows(f.db, scope);
  const tables = Object.fromEntries(
    PROJECT_DATA_CARRIED_TABLES.map((table) => [table, rows[table].map((row) => mask.row(table, row))]),
  );
  tables.sessions = tables.sessions!.map((session) => mask.counted(session));
  return {
    format: "work-intelligence-export",
    formatVersion: PROJECT_DATA_FORMAT_VERSION,
    schemaVersion: LATEST_SCHEMA_VERSION,
    exportedAt: "2026-03-01T00:00:00.000Z",
    scope,
    tables,
  } as unknown as ProjectDataExport;
}

export const finalizeInput = (root: string, key: string, more: object = {}) => ({
  projectRoot: root,
  idempotencyKey: key,
  title: `Synthetic ${key}`,
  summary: "Synthetic.",
  completedAt: "2026-03-01T00:00:00.000Z",
  changedFiles: ["src/a.ts"],
  verification: { status: "passed" },
  ...more,
});

/** The content of every row a Session write touches, to see that a refusal stored nothing. */
export const contentOf = (f: Fixture) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        [
          "sessions",
          "work_events",
          "session_summary_updates",
          "session_work_summary_updates",
          "session_verification_updates",
          "report_synthesis_requests",
        ].map((table) => f.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()),
      ),
    )
    .digest("hex");

/** Fills a Session's long columns until about 2,000 bytes are left of the row limit, `past` bytes past it if set. */
export function fillRow(f: Fixture, sessionId: string, left = 2_000) {
  const set = (column: string, value: string) =>
    f.db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, sessionId);
  set("summary", `x${"\u0001".repeat(V - 40_002)}x`);
  set("changed_files_json", JSON.stringify([`${"\u6f22".repeat(V - 105)}z`]));
  set("changed_file_changes_json", JSON.stringify([{ path: `${"\u6f22".repeat(V - 1_000)}z`, status: "modified" }]));
  set(
    "changed_files_provenance_json",
    JSON.stringify([{ path: "src/a.ts", sources: ["agent"], references: [`${"\u6f22".repeat(V - 1_000)}z`] }]),
  );
  const row = maskedExport(f).tables.sessions[0];
  const free = R - Buffer.byteLength(JSON.stringify(row)) - left;
  set(
    "work_summary_json",
    JSON.stringify({
      outcomes: [`${"\u6f22".repeat(Math.floor(free / 3))}z`],
      scope: [],
      decisions: [],
      verification: [],
      nextSteps: [],
    }),
  );
}
