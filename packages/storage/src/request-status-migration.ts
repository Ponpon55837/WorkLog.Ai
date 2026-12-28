import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "@work-intelligence/shared";
import { openAttached } from "./database-open.js";

type StoredSchema = Map<string, string | null>;

/** A shipped migration is never edited, so these are literals: the statuses of each table before and after it. */
const WIDENED_CHECKS = [
  {
    table: "agent_review_requests",
    before: "'pending', 'processing', 'completed', 'failed', 'cancelled'",
    after: "'pending', 'processing', 'completed', 'failed', 'cancelled', 'elsewhere'",
    columns: { idempotency_key: "probe", item_count: 0 },
  },
  {
    table: "outstanding_cleanup_requests",
    before: "'pending', 'awaiting_review', 'completed', 'cancelled'",
    after: "'pending', 'awaiting_review', 'completed', 'cancelled', 'elsewhere'",
    columns: { idempotency_key: "probe", item_count: 0 },
  },
  {
    table: "knowledge_candidate_requests",
    before: "'pending', 'processing', 'completed', 'failed', 'cancelled'",
    after: "'pending', 'processing', 'completed', 'failed', 'cancelled', 'elsewhere'",
    columns: {},
  },
] as const;

const checkSql = (statuses: string): string => `CHECK (status IN (${statuses}))`;

function storedSchema(db: DatabaseSync): StoredSchema {
  const rows = db.prepare("SELECT type, name, sql FROM sqlite_master").all() as Array<{
    type: string;
    name: string;
    sql: string | null;
  }>;
  return new Map(rows.map(({ type, name, sql }) => [`${type} ${name}`, sql]));
}

/** The schema with each CHECK widened. A table that does not hold its CHECK exactly once stops the upgrade. */
function widenedSchema(schema: StoredSchema): StoredSchema {
  const widened: StoredSchema = new Map(schema);
  for (const { table, before, after } of WIDENED_CHECKS) {
    const parts = (schema.get(`table ${table}`) ?? "").split(checkSql(before));
    if (parts.length !== 2) throw new Error(`${table} does not hold the status CHECK this upgrade changes.`);
    widened.set(`table ${table}`, parts.join(checkSql(after)));
  }
  return widened;
}

/** `PRAGMA writable_schema` has no effect on a defensive connection, which every connection here is by default. */
function writeTableTexts(db: DatabaseSync, schema: StoredSchema): void {
  const { schema_version: version } = db.prepare("PRAGMA schema_version").get() as { schema_version: number };
  db.enableDefensive(false);
  try {
    db.exec("PRAGMA writable_schema = ON");
    const write = db.prepare("UPDATE sqlite_master SET sql = ? WHERE type = 'table' AND name = ?");
    for (const { table } of WIDENED_CHECKS) write.run(schema.get(`table ${table}`)!, table);
    // Other connections read the schema again only when this number moves.
    db.exec(`PRAGMA schema_version = ${version + 1}`);
  } finally {
    // RESET also has this connection read the written schema.
    db.exec("PRAGMA writable_schema = RESET");
    db.enableDefensive(true);
  }
}

/**
 * Has SQLite take a row of the new status under each written text, in a database of its own: a row written here would
 * fire the triggers of the table, and taking it back would journal pages to the temporary folder.
 */
function probeStatus(schema: StoredSchema): void {
  const probe = openAttached(":memory:");
  try {
    // The one row the others reference.
    probe.exec("CREATE TABLE projects (id TEXT PRIMARY KEY); INSERT INTO projects VALUES ('probe')");
    for (const { table, columns } of WIDENED_CHECKS) {
      probe.exec(schema.get(`table ${table}`)!);
      const row = { id: "probe", project_id: "probe", status: "elsewhere", requested_at: nowIso(), ...columns };
      const names = Object.keys(row);
      probe
        .prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
        .run(...Object.values(row));
    }
  } finally {
    probe.close();
  }
}

/**
 * Adds the status `elsewhere` to the CHECK of the three request tables by changing their stored text, which no row
 * depends on: every stored row already meets the wider CHECK. Rebuilding a table instead would delete the rows that
 * reference it, because foreign keys cannot be switched off inside the upgrade's transaction. O(schema), no table read.
 */
export function allowElsewhereStatus(db: DatabaseSync): void {
  const widened = widenedSchema(storedSchema(db));
  writeTableTexts(db, widened);
  const stored = storedSchema(db);
  if (stored.size !== widened.size || [...widened].some(([key, sql]) => stored.get(key) !== sql)) {
    throw new Error("The stored schema is not the one this upgrade wrote.");
  }
  probeStatus(stored);
}
