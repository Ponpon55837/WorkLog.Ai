// A projection's version moves only with the schema's (#659): a permanent deletion is refused by a projection stored at
// a higher version than the process runs, and only a newer schema keeps such a process from writing at all.
import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Derived, ProjectionDefinition } from "../../packages/storage/src/projector/projector.js";
import { PROJECTIONS } from "../../packages/storage/src/projector/projections.js";
import { SCHEMA_MIGRATION_VERSIONS } from "../../packages/storage/src/schema-migrations.js";
import { CELLS } from "../../packages/storage/src/stored-cells.js";
import { DAMAGED_TEXTS } from "../helpers/damaged-texts.js";
import { insertProject } from "../helpers/project-rows.js";
import { closeStore, openStore } from "../helpers/session-paths-world.js";

/**
 * The projection versions each schema runs. A new projection version goes under a new migration, never into an entry
 * a release has shipped.
 */
const VERSIONS_AT: Readonly<Record<number, Readonly<Record<string, number>>>> = {
  77: { session_paths: 1, search: 2 },
  78: { session_paths: 2, search: 2 },
  79: { session_paths: 2, search: 2, session_text: 1 },
  80: { session_paths: 3, search: 2, session_text: 1 },
  84: { session_paths: 4, search: 2, session_text: 1 },
  85: { session_paths: 5, search: 3, session_text: 1, knowledge_page_state: 2 },
  97: { session_paths: 5, search: 3, session_text: 2, knowledge_page_state: 2 },
  99: { session_paths: 7, search: 4, session_text: 5, knowledge_page_state: 3 },
};

/**
 * What each projection derives of one fixed world, each JSON cell of it in turn with every text below. Where a digest
 * moves, a row built before is not what the rule gives now: raise the version, pin it above, and only then the digest.
 */
const DERIVED: Readonly<Record<string, string>> = {
  "knowledge_page_state 3": "a15d0ffe3fed4640",
  "search 4": "9920b99c5249cd0f",
  "session_paths 7": "057bbcd624aa84f1",
  "session_text 5": "0cfcd23b051fb34d",
};

const AT = "2031-01-01T00:00:00.000Z";
const LATER = "2031-01-02T00:00:00.000Z";
/** Good texts of every shape the rules tell apart, beside the damaged ones. */
const TEXTS = [
  ...DAMAGED_TEXTS,
  '{"status":"in_progress"}',
  '{"status":"passed"}',
  '{"status":"passed","gaps":["x"]}',
  '{"status":"passed","gaps":7}',
  '{"decisions":["a"],"nextSteps":["b"]}',
  '["src/a.ts","C:\\\\b.ts"]',
  '[{"path":"src/a.ts","previousPath":"src/b.ts"}]',
  '[{"path":"src/a.ts"},7]',
  '[{"heading":"h","content":"c","sourceSessionIds":["s-1"]}]',
  '[{"heading":"h","content":"c","sourceSessionIds":[]}]',
  '[{"heading":"h"}]',
  '{"cited":["s-1"],"files":["src/a.ts"],"linked":[]}',
  '{"cited":[],"files":[],"linked":[],"lack":true,"h":1,"w":1}',
  '[{"k":0,"stale":["s-1"]}]',
];
const OWNERS = [
  { type: "session", table: "sessions", id: "s-1" },
  { type: "knowledge", table: "knowledge", id: "k-1" },
  { type: "knowledge_page", table: "knowledge_pages", id: "p-1" },
] as const;

function insert(db: DatabaseSync, table: string, row: Readonly<Record<string, SQLInputValue>>): void {
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...Object.values(row),
  );
}

function fixedWorld(db: DatabaseSync): void {
  const times = { created_at: AT, updated_at: AT };
  // As written: a row hashes the root, whose stored form is another on each system.
  insertProject(
    db,
    { id: "project-1", name: "Orchard", root_path: "/orchard", status: "tracked", ...times },
    "as-written",
  );
  const project = { project_id: "project-1", ...times };
  for (const id of ["s-1", "s-2"])
    insert(db, "sessions", {
      ...{ id, ...project, idempotency_key: id, status: "finalized", title: `Work ${id}`, summary: "pears" },
      ...{ work_summary_json: "{}", changed_files_json: '["src/a.ts"]', changed_file_changes_json: "[]" },
      ...{ changed_files_confirmed: 1, started_at: AT, completed_at: id === "s-1" ? AT : LATER },
    });
  insert(db, "knowledge", {
    idempotency_key: "k-1",
    id: "k-1",
    ...project,
    kind: "decision",
    title: "Rule",
    body: "apples",
    status: "active",
  });
  insert(db, "knowledge_pages", {
    ...{
      id: "p-1",
      ...project,
      slug: "page",
      title: "Page",
      question: "Which?",
      version: 1,
      reviewed_through_revision: 1,
    },
    ...{ covered_through_completed_at: AT, covered_through_session_id: "s-1", sourced_through: AT },
    sections_json: '[{"heading":"h","content":"c","sourceSessionIds":["s-1"]}]',
  });
}

/** Everything `projection` derives there, one line for each text in each cell, live and, for a Session, voided. */
function derivedLines(db: DatabaseSync, projection: ProjectionDefinition): string[] {
  const lines: string[] = [];
  const derive = (type: string, id: string): Derived | string => {
    try {
      return projection.derive(db, { type, id });
    } catch (error) {
      return String(error);
    }
  };
  for (const { type, table, id } of OWNERS) {
    if (!(type in projection.sourceKeys)) continue;
    for (const column of Object.keys(CELLS[table]).filter((name) => name.endsWith("_json")))
      for (const voided of type === "session" ? [null, LATER] : [undefined])
        for (const text of TEXTS) {
          db.exec("SAVEPOINT one");
          try {
            db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(text, id);
            if (voided !== undefined) db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(voided, id);
            lines.push(
              JSON.stringify([column, voided ?? null, text, derive(type, id)], (_key, value: unknown) =>
                typeof value === "bigint" ? String(value) : value instanceof Uint8Array ? [...value] : value,
              ),
            );
          } catch (error) {
            if (text !== null) throw error;
          }
          db.exec("ROLLBACK TO one; RELEASE one");
        }
  }
  return lines;
}

const digestOf = (lines: readonly string[]) => createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);

describe("projection versions", () => {
  const schemas = Object.keys(VERSIONS_AT).map(Number);

  it("are those pinned for the newest schema that pins any", () => {
    const running = Object.fromEntries(PROJECTIONS.map((projection) => [projection.name, projection.version]));
    expect(running).toEqual(VERSIONS_AT[Math.max(...schemas)]);
  });

  it("are pinned under migrations that exist, each entry newer in some projection than the one before", () => {
    expect(schemas.filter((version) => !SCHEMA_MIGRATION_VERSIONS.includes(version))).toEqual([]);
    for (const [earlier, later] of schemas.slice(1).map((version, at) => [schemas[at]!, version])) {
      const [before, after] = [VERSIONS_AT[earlier!]!, VERSIONS_AT[later!]!];
      expect(Object.keys(after).some((name) => after[name]! > (before[name] ?? 0))).toBe(true);
      expect(Object.keys(before).filter((name) => (after[name] ?? 0) < before[name]!)).toEqual([]);
    }
  });

  it("stand for what the rules derive: a rule that answers otherwise has a version of its own", () => {
    const opened = openStore();
    try {
      fixedWorld(opened.db);
      const found = PROJECTIONS.map((projection) => {
        const lines = derivedLines(opened.db, projection);
        expect(lines.length, projection.name).toBeGreaterThan(150);
        return [`${projection.name} ${projection.version}`, digestOf(lines)];
      });
      expect(Object.fromEntries(found)).toEqual(DERIVED);
    } finally {
      closeStore(opened);
    }
  });
});
