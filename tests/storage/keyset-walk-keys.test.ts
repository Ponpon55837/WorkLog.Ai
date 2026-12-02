import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  KNOWLEDGE_BY_CREATED,
  OUTSTANDING_BY_ID,
  SESSIONS_BY_CREATED,
  WALK_KEY_COLUMNS,
} from "../../packages/storage/src/query/keyset-specs.js";

const sourceRoot = fileURLToPath(new URL("../../packages/storage/src/", import.meta.url));

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

/** Statements that assign to a column: `UPDATE t SET a = ?, b = ?` up to its WHERE, and `INSERT OR REPLACE INTO t`. */
function writesTo(text: string, table: string, column: string): boolean {
  const update = new RegExp(`UPDATE\\s+${table}\\s+SET\\s+([\\s\\S]*?)(?:\\bWHERE\\b|\`|";)`, "gi");
  for (const match of text.matchAll(update)) {
    if (new RegExp(`(^|[\\s,(])${column}\\s*=`, "i").test(match[1]!)) return true;
  }
  return new RegExp(`INSERT\\s+OR\\s+REPLACE\\s+INTO\\s+${table}\\b`, "i").test(text);
}

/** One-time backfills in a migration, which runs before any cursor of the new spec version can exist. */
const MIGRATION_BACKFILLS = new Set(["schema-migrations.ts: knowledge_audit.sequence"]);

describe("walk keys", () => {
  it("are columns no statement in the storage package ever updates", () => {
    const problems: string[] = [];
    for (const file of sources(sourceRoot)) {
      const text = readFileSync(file, "utf8");
      for (const [table, columns] of Object.entries(WALK_KEY_COLUMNS)) {
        for (const column of columns) {
          const problem = `${file.replace(sourceRoot, "")}: ${table}.${column}`;
          if (writesTo(text, table, column) && !MIGRATION_BACKFILLS.has(problem)) problems.push(problem);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("detects an update of a walk column in its own scanner", () => {
    expect(
      writesTo("db.prepare(`UPDATE sessions SET title = ?, created_at = ? WHERE id = ?`)", "sessions", "created_at"),
    ).toBe(true);
    expect(writesTo("UPDATE sessions SET title = ? WHERE created_at = ?", "sessions", "created_at")).toBe(false);
    expect(writesTo("INSERT OR REPLACE INTO knowledge (id) VALUES (?)", "knowledge", "id")).toBe(true);
  });

  it("are the columns the walk specs order by", () => {
    const orderedBy = (spec: { columns: ReadonlyArray<{ sql: string }> }) =>
      spec.columns.map((c) => c.sql.split(".")[1]);
    expect(orderedBy(SESSIONS_BY_CREATED)).toEqual(WALK_KEY_COLUMNS.sessions);
    expect(orderedBy(KNOWLEDGE_BY_CREATED)).toEqual(WALK_KEY_COLUMNS.knowledge);
    expect(orderedBy(OUTSTANDING_BY_ID)).toEqual(WALK_KEY_COLUMNS.outstanding_items);
  });
});
