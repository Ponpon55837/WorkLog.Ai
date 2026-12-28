import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { PROJECT_DATA_CARRIED_TABLES } from "../../packages/core/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { FIELD_TARGETS, PROJECT_DATA_FIELDS } from "../../packages/storage/src/project-data-fields.js";

/** Columns whose target has no foreign key, so the schema cannot say it. */
const WITHOUT_FOREIGN_KEY = [
  "agent_review_request_items.source_session_id sessions names",
  "knowledge.last_confirmed_session_id sessions derived",
  "knowledge.supersedes_id knowledge ref",
  "outstanding_item_events.actor_session_id sessions names",
  "void_audit.session_id sessions parent",
];

describe("the field table", () => {
  const db = new DatabaseSync(":memory:");
  initializeWorkIntelligenceDatabase(db, ":memory:");
  const foreignKeys = PROJECT_DATA_CARRIED_TABLES.flatMap((table) =>
    (
      db
        .prepare(
          `SELECT "from" AS column, "table" AS target, on_delete FROM pragma_foreign_key_list('${table}') WHERE "to" = 'id'`,
        )
        .all() as Array<{ column: string; target: string; on_delete: string }>
    )
      // `to = 'id'` drops the other columns of a composite key; the project has a kind of its own.
      .filter(({ column }) => column !== "project_id")
      .map((key) => ({ table, ...key })),
  );

  it("classifies every table a file carries", () => {
    expect(Object.keys(PROJECT_DATA_FIELDS).sort()).toEqual([...PROJECT_DATA_CARRIED_TABLES].sort());
  });

  it("names exactly the targets the foreign keys name, and the ones without a key", () => {
    const listed = FIELD_TARGETS.map(({ table, column, target }) => `${table}.${column} ${target}`);
    const keyed = foreignKeys.map(({ table, column, target }) => `${table}.${column} ${target}`);
    const unkeyed = WITHOUT_FOREIGN_KEY.map((line) => line.replace(/ \w+$/, ""));
    expect([...listed].sort()).toEqual([...new Set([...keyed, ...unkeyed])].sort());
    const kinds = FIELD_TARGETS.map(({ table, column, target, kind }) => `${table}.${column} ${target} ${kind}`);
    expect(kinds).toEqual(expect.arrayContaining(WITHOUT_FOREIGN_KEY));
  });

  it("calls a column a parent when its target's deletion takes the row, and a reference when it empties it", () => {
    const kinds = new Map(FIELD_TARGETS.map(({ table, column, kind }) => [`${table}.${column}`, kind]));
    const wrong = foreignKeys.filter(({ table, column, on_delete }) => {
      const kind = kinds.get(`${table}.${column}`);
      // A review item keeps the id of the Knowledge it became, for its history.
      if (table === "agent_review_request_items" && column === "knowledge_id") return kind !== "names";
      return kind !== (on_delete === "SET NULL" ? "ref" : "parent");
    });
    expect(wrong).toEqual([]);
  });
});
