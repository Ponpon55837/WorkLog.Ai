// Which rows a deletion record has to name, and which columns a deletion only empties. Both are read from the schema;
// the few facts the schema does not state (a reference without a foreign key) are the two lists below.
import { contentColumns } from "../p40-version-trigger/designs.mjs";
import { PROJECT_DATA_TABLES } from "../p40-version-trigger/lib.mjs";

/** The reference that makes a row part of another one although no foreign key says so: [target table, id] or nothing. */
const ATTENTION_TARGET = {
  decision: "session_decisions",
  knowledge: "knowledge",
  knowledge_page: "knowledge_pages",
  synthesis: "report_synthesis_requests",
  backfill: "metadata_backfill_requests",
  cleanup: "outstanding_cleanup_requests",
  // These two count something over a whole project: their source is the project.
  outstanding: "projects",
  metadata: "projects",
};
export const SOFT_PARENTS = {
  void_audit: (row) => [["sessions", row.session_id]],
  attention_preferences: (row) => (ATTENTION_TARGET[row.kind] ? [[ATTENTION_TARGET[row.kind], row.source_id]] : []),
  agent_review_request_items: (row) => (row.item_kind === "decision" ? [["sessions", row.source_session_id]] : []),
  report_summary_replacements: (row) => [
    ["projects", row.project_id],
    ["report_summaries", row.replaced_id],
    ["report_summaries", row.replaced_by_id],
  ],
};

/** Columns that hold an id without a foreign key and do not make their row part of the row they name. */
export const EXPLAINED_IDS = {
  "knowledge.last_confirmed_session_id": "emptied with last_confirmed_at when the Session goes",
  "knowledge.supersedes_id": "names another Knowledge; the row stands without it",
  "knowledge_pages.covered_through_session_id": "a position in time, read together with its completed_at",
  "outstanding_item_events.actor_session_id": "who changed the item; the event is the item's",
  "agent_review_request_items.item_id": "a review item outlives a candidate or Knowledge it judged",
  "agent_review_request_items.submission_id": "same request, which is its parent",
  "knowledge_page_versions.read_from_session_id": "a position in time, as in the page",
  "sessions.external_session_id": "the id another program gave the Session",
};

/** Tables that are not project data (tests/storage/project-data-coverage.test.ts lists why, table by table). */
const NOT_PROJECT_DATA =
  /^(schema_migrations|search_.*|related_work_.*|.*_audits?|agent_read_audit_records|database_maintenance_runs|change_revisions)$/;
/** The experiment's own two tables. */
const OWN = new Set(["deletion_record", "cleared_refs"]);

export function foreignKeys(db, table) {
  return db
    .prepare(
      `SELECT "from" AS "column", "table" AS target, "to" AS named, on_delete FROM pragma_foreign_key_list('${table}')`,
    )
    .all();
}

/**
 * Every table of the database in one of five classes:
 *   project      the root
 *   direct       belongs to a project and to nothing else: a deletion names it
 *   parent       a foreign key ON DELETE CASCADE, or a listed soft parent, leads to a row that is named
 *   not data     no project data
 *   unclassified none of these, or an id column that neither a foreign key nor a list explains
 */
export function classify(db, { soft = SOFT_PARENTS, explained = EXPLAINED_IDS } = {}) {
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map(({ name }) => name)
    .filter((name) => !OWN.has(name));
  const data = new Set(PROJECT_DATA_TABLES);
  return tables.map((table) => {
    if (!data.has(table) && NOT_PROJECT_DATA.test(table)) return { table, kind: "not data", why: "" };
    if (table === "projects") return { table, kind: "project", why: "" };
    const keys = foreignKeys(db, table);
    const parents = [
      ...new Set(keys.filter((k) => k.on_delete === "CASCADE" && k.target !== "projects").map((k) => k.target)),
    ];
    const loose = db
      .prepare(`SELECT name FROM pragma_table_info('${table}') WHERE name LIKE '%\\_id' ESCAPE '\\'`)
      .all()
      .map(({ name }) => name)
      .filter((name) => !keys.some((k) => k.column === name) && !(`${table}.${name}` in explained));
    if (loose.length > 0 && !(table in soft))
      return { table, kind: "unclassified", why: `no foreign key: ${loose.join(", ")}` };
    if (parents.length > 0)
      return { table, kind: "parent", why: parents.join(", ") + (table in soft ? " (and a listed one)" : "") };
    if (table in soft) return { table, kind: "parent", why: "listed, no foreign key" };
    if (keys.some((k) => k.target === "projects"))
      return { table, kind: "direct", why: keys.find((k) => k.target === "projects").on_delete };
    return { table, kind: "unclassified", why: "no way to a project" };
  });
}

/** The tables whose rows a deletion record names. */
export const recordedTables = (db) =>
  classify(db)
    .filter(({ kind }) => kind === "project" || kind === "direct")
    .map(({ table }) => table);

/** table -> (row) => the [table, id] pairs one step up, by the ids the file states. */
export function parentsOf(db, { soft = SOFT_PARENTS } = {}) {
  return Object.fromEntries(
    PROJECT_DATA_TABLES.map((table) => {
      // A composite key also repeats project_id or request_id; only the column that holds the parent's id counts.
      const up = foreignKeys(db, table).filter(
        (k) => k.named === "id" && (k.on_delete === "CASCADE" || k.target === "projects"),
      );
      return [
        table,
        (row) =>
          [...up.map((k) => [k.target, row[k.column]]), ...(soft[table]?.(row) ?? [])].filter(
            ([, id]) => typeof id === "string",
          ),
      ];
    }),
  );
}

/**
 * The references a deletion empties while their row stays: ON DELETE SET NULL ∩ content columns, and the pair of the
 * last confirmation. `project_id` is out (the deletion of a project deletes those rows), and `review_request_id` is
 * out because the product already has its own rule for it (`requestReferences`).
 */
export function clearedGroups(db, { supersedes = true } = {}) {
  const groups = PROJECT_DATA_TABLES.flatMap((table) =>
    foreignKeys(db, table)
      .filter((k) => k.on_delete === "SET NULL" && contentColumns(table).includes(k.column))
      .filter((k) => k.target !== "projects" && k.target !== "agent_review_requests")
      .map((k) => ({ table, columns: [k.column], target: k.target })),
  );
  groups.push({ table: "knowledge", columns: ["last_confirmed_session_id", "last_confirmed_at"], target: "sessions" });
  // Not a foreign key, so the formula does not find it; the import refuses a row whose predecessor is missing.
  if (supersedes) groups.push({ table: "knowledge", columns: ["supersedes_id"], target: "knowledge" });
  return groups;
}

/** Set once, when the row is made, and never emptied by a person: a value always beats an empty one. */
export const WRITE_ONCE = { knowledge: ["session_id", "supersedes_id"], knowledge_candidates: ["session_id"] };
