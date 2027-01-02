// An export stops at a row whose parent is gone or says otherwise, and an import refuses the same rows: both read one
// list of references. Each reference is broken in each way it can be, in the database and in a file alike.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_CARRIED_TABLES,
  PROJECT_DATA_EXPORT_COLUMNS,
  type ProjectDataCarriedTable,
  type ProjectDataExport,
  type ProjectDataRow,
  type ProjectDataTable,
  type ProjectDataValue,
} from "../../packages/core/src/index.js";
import { completenessChecks, incompleteTables } from "../../packages/storage/src/project-data-completeness.js";
import { runReadTransaction } from "../../packages/storage/src/project-data-export.js";
import { isFoundBy, rowsOfProjects, withExportSessions } from "../../packages/storage/src/project-data-export-rows.js";
import {
  parentTableOf,
  PROJECT_DATA_REFERENCES,
  type ProjectDataReference,
} from "../../packages/storage/src/project-data-references.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { fixtureId, insertRow, seedProjectDataWorld, type SeededProjectDataWorld } from "./project-data-world.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directory = makeTemporaryDirectory("wi-completeness-");
let world: SeededProjectDataWorld;
let db: DatabaseSync;
let file: ProjectDataExport;

beforeAll(() => {
  world = seedProjectDataWorld(directory);
  db = world.store.databaseHandle;
  citeWhatTheWorldDoesNot();
  file = world.store.exportProjectData(everyProject(world.store));
  // The product cannot write the rows below: the keys and triggers that refuse them are taken off this copy.
  db.exec("PRAGMA foreign_keys = OFF");
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger'").all())
    db.exec(`DROP TRIGGER "${String(name)}"`);
});
afterAll(() => {
  world.store.close();
  rmSync(directory, { recursive: true, force: true });
});

/** One row whose reference is changed, and the parents made for it. */
interface Planted {
  table: ProjectDataTable;
  id: string;
  column: string;
  value: string;
  parents: Array<{ table: ProjectDataTable; row: ProjectDataRow }>;
}

/** The references of a normal world that `seedProjectDataWorld` leaves empty. */
function citeWhatTheWorldDoesNot(): void {
  const [[first, second, third]] = world.sessionIds;
  for (const voided of [true, false]) world.store.setSessionVoid({ sessionId: third, voided, reason: "Fictional." });
  const decision = db.prepare("SELECT id FROM session_decisions WHERE session_id = ?").get(first)!.id as string;
  const knowledge = db
    .prepare("SELECT id FROM knowledge WHERE session_id = ? AND supersedes_id IS NOT NULL")
    .get(first) as { id: string };
  const review = fixtureId("agent-review-request");
  const at = "2026-09-28T12:00:00.000Z";
  db.prepare("UPDATE knowledge SET last_confirmed_session_id = ?, last_confirmed_at = ? WHERE id = ?").run(
    second,
    at,
    knowledge.id,
  );
  db.prepare("UPDATE session_decisions SET review_request_id = ? WHERE id = ?").run(review, decision);
  db.prepare("UPDATE knowledge_candidates SET review_request_id = ?").run(review);
  db.prepare("UPDATE knowledge_pages SET checked_through_session_id = ? WHERE id = ?").run(
    first,
    fixtureId("page-alpha"),
  );
  db.prepare("UPDATE agent_review_request_items SET item_id = ?, knowledge_id = ?").run(decision, knowledge.id);
  const item = db.prepare("SELECT * FROM agent_review_request_items").get() as ProjectDataRow;
  const ofCandidate = {
    id: fixtureId("agent-review-item-2"),
    item_kind: "candidate",
    item_id: fixtureId("candidate-alpha"),
  };
  insertRow(db, "agent_review_request_items", { ...item, ...ofCandidate, knowledge_id: null, position: 1 });
  db.prepare("UPDATE agent_review_requests SET item_count = 2").run();
}

const rowsOf = (table: ProjectDataTable) => file.tables[table as ProjectDataCarriedTable] ?? [];
const rowIn = (table: ProjectDataTable, id: unknown) => rowsOf(table).find((row) => row.id === id);

/** A row that cites by the reference, if there is one by no other reference of the same table that has a condition. */
function citing({ table, column, when }: ProjectDataReference): ProjectDataRow {
  const rows = rowsOf(table).filter((row) => row[column] !== null && (!when || row[when.column] === when.value));
  const conditions = PROJECT_DATA_REFERENCES.flatMap((other) =>
    other.table === table && other.when ? [other.when] : [],
  );
  const row = (when ? undefined : rows.find((one) => !conditions.some((at) => one[at.column] === at.value))) ?? rows[0];
  if (!row) throw new Error(`No row of ${table} cites by ${column}.`);
  return row;
}

/** A second parent like the one the row has, but for the given columns; the row then cites it. */
function plantParent(reference: ProjectDataReference, changed: ProjectDataRow): Planted {
  const { table, column, parent } = reference;
  const row = citing(reference);
  const copy = { ...copyOf(parent, rowIn(parent, row[column])!), ...changed };
  return { table, id: String(row.id), column, value: String(copy.id), parents: [{ table: parent, row: copy }] };
}

/** Tables of which two rows cannot stand for the same thing: the copy takes the row's place. */
const ONE_OF_A_KIND: ReadonlySet<ProjectDataTable> = new Set([
  "evidence",
  "outstanding_cleanup_proposals",
  "outstanding_cleanup_request_items",
]);

function copyOf(table: ProjectDataTable, row: ProjectDataRow): ProjectDataRow {
  if (ONE_OF_A_KIND.has(table)) return row;
  const unique: Record<string, ProjectDataValue> = { id: `copy-of-${String(row.id)}` };
  if (typeof row.idempotency_key === "string") unique.idempotency_key = `copy-of-${row.idempotency_key}`;
  if (typeof row.position === "number") unique.position = row.position + 50;
  if (table === "sessions") unique.external_session_id = "copied-client-session";
  return { ...row, ...unique };
}

/** Runs `read` as an export of the projects does: in a read transaction, their Sessions listed. */
const inExport = <T>(projectIds: string[], read: () => T): T =>
  runReadTransaction(db, () => withExportSessions(db, projectIds, read));

/** Whether an import into an empty database takes the row as it is. */
function importTakes({ table, id, column, value, parents }: Planted): boolean {
  const bundle = structuredClone(file);
  const tables = bundle.tables as Record<ProjectDataTable, ProjectDataRow[]>;
  for (const parent of parents)
    tables[parent.table] = [...tables[parent.table].filter((row) => row.id !== parent.row.id), parent.row];
  const target = tables[table].find((row) => row.id === id)! as Record<string, ProjectDataValue>;
  target[column] = value;
  const store = new WorkIntelligenceStore(":memory:");
  try {
    const { conflictDetails, knowledgeSessionCleared = 0 } = store.previewProjectDataImport({ bundle });
    const refused = conflictDetails.some((conflict) => conflict.table === table && conflict.id === id);
    return !refused && (table !== "knowledge" || knowledgeSessionCleared === 0);
  } finally {
    store.close();
  }
}

/** Whether an export of the projects stops at the row. */
function exportStops({ table, id, column, value, parents }: Planted, projectIds: string[]): boolean {
  db.exec("BEGIN");
  try {
    for (const parent of parents) {
      db.prepare(`DELETE FROM ${parent.table} WHERE id = ?`).run(parent.row.id!);
      insertRow(db, parent.table, parent.row);
    }
    db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(value, id);
    return withExportSessions(db, projectIds, () => incompleteTables(db, projectIds)).some(
      (found) => found.table === table && found.ids.includes(id),
    );
  } finally {
    db.exec("ROLLBACK");
  }
}

const named = PROJECT_DATA_REFERENCES.map((reference) => {
  const { table, column, when } = reference;
  return [`${table}.${column}${when ? ` (${when.value})` : ""}`, reference] as const;
}).filter(([, { table }]) => (PROJECT_DATA_EXPORT_COLUMNS[table] as readonly string[]).includes("project_id"));

describe("an export and an import judge the same rows by one list", () => {
  it("and both take the world as the product wrote it", () => {
    expect(inExport(world.projectIds, () => incompleteTables(db, world.projectIds))).toEqual([]);
    const store = new WorkIntelligenceStore(":memory:");
    expect(store.previewProjectDataImport({ bundle: file }).conflictDetails).toEqual([]);
    store.close();
  });

  it.each(named)("%s: the parent is gone", (_name, reference) => {
    const { table, column } = reference;
    const planted = { table, id: String(citing(reference).id), column, value: "a-parent-that-is-gone", parents: [] };
    const stops = exportStops(planted, world.projectIds);
    // The rows of these tables are looked for from the parent, so without one a row is of no project. The next test
    // says what keeps the parent there.
    if (isFoundBy(table, column)) return expect([stops, importTakes(planted)]).toEqual([false, false]);
    expect(stops).toBe(!importTakes(planted));
    expect(stops).toBe(reference.optional !== true);
  });

  it("keeps by a foreign key every parent that rows are found through, but the Session of a void record", () => {
    // `void_audit.session_id` has no key: the deletion of a Session removes its void records in the same transaction.
    const loose = PROJECT_DATA_REFERENCES.filter(({ table, column }) => isFoundBy(table, column)).filter(
      ({ table, column }) =>
        !db
          .prepare(`PRAGMA foreign_key_list(${table})`)
          .all()
          .some((key) => key.from === column),
    );
    expect(loose.map(({ table, column }) => `${table}.${column}`)).toEqual(["void_audit.session_id"]);
  });

  it.each(named)("%s: the parent is another project's", (_name, reference) => {
    const row = citing(reference);
    const other = world.projectIds.find((id) => id !== row.project_id)!;
    // The one reference whose rule is the Session, not the project.
    const ofSession = !reference.agree.some((rule) => rule.own === "project_id");
    const planted = plantParent(
      reference,
      ofSession ? { session_id: world.sessionIds[1][0], project_id: other } : { project_id: other },
    );
    expect(importTakes(planted)).toBe(false);
    expect(exportStops(planted, world.projectIds)).toBe(true);
    // One of the two projects by itself: each is asked for where an index leads from it to the row.
    const byParent = isFoundBy(reference.table, reference.column);
    expect(exportStops(planted, [String(row.project_id)])).toBe(!byParent);
    // A cleanup row is itself of the project of its request, whatever it says.
    const parentIsFound = !isFoundBy(reference.parent, "request_id");
    expect(exportStops(planted, [other])).toBe(!ofSession && !reference.unindexed && parentIsFound);
  });

  const agreeing = named.flatMap(([name, reference]) =>
    reference.agree
      .filter((rule) => rule.own !== "project_id")
      .map(
        (rule) =>
          [
            `${name}: ${rule.own ?? "-"} = ${rule.through ? `${rule.through}.` : ""}${rule.parent}`,
            reference,
            rule,
          ] as const,
      ),
  );
  /** Another value the column may hold. */
  const OTHER_VALUE: Record<string, ProjectDataValue> = {
    review_status: "rejected",
    target_status: "not_needed",
    examined_submission_id: null,
  };

  it.each(agreeing)("%s", (_name, reference, rule) => {
    let planted: Planted;
    if (rule.through === undefined) {
      const other =
        OTHER_VALUE[rule.parent] ?? (rule.parent.endsWith("session_id") ? world.sessionIds[0][1] : "another");
      const changed =
        rule.parent === "id" ? {} : { [rule.parent]: rule.parent in OTHER_VALUE ? OTHER_VALUE[rule.parent]! : other };
      planted = plantParent(reference, changed);
    } else {
      const between = parentTableOf(reference.parent, rule.through);
      const parent = rowIn(reference.parent, citing(reference)[reference.column])!;
      const far = { ...copyOf(between, rowIn(between, parent[rule.through])!), [rule.parent]: "another" };
      planted = plantParent(reference, { [rule.through]: far.id! });
      planted.parents.push({ table: between, row: far });
    }
    expect(importTakes(planted)).toBe(false);
    expect(exportStops(planted, world.projectIds)).toBe(true);
  });
});

describe("the list of references", () => {
  it("holds every column of a carried table that names a row, or says here why not", () => {
    const notParents: Record<string, string> = {
      project_id: "the project itself: a foreign key, and the condition a row is chosen by",
      "sessions.idempotency_key": "a caller's word",
      "sessions.external_session_id": "the Agent client's own id",
      "agent_review_request_items.submission_id": "the mark of a verdict: nothing reads a submission by it",
      "knowledge_pages.covered_through_session_id": "a position in time: the Session may be deleted",
      "knowledge_page_versions.read_from_session_id": "a position in time: the Session may be deleted",
    };
    const listed = new Set(PROJECT_DATA_REFERENCES.map(({ table, column }) => `${table}.${column}`));
    const unlisted = PROJECT_DATA_CARRIED_TABLES.flatMap((table) =>
      PROJECT_DATA_EXPORT_COLUMNS[table]
        .filter((column) => column.endsWith("_id") && !(column in notParents))
        .map((column) => `${table}.${column}`),
    ).filter((name) => !listed.has(name) && !(name in notParents));
    expect(unlisted).toEqual([]);
  });

  it("is read through an index from both sides, as the rows of every kind are, whatever other projects hold", () => {
    const rows = PROJECT_DATA_CARRIED_TABLES.map((table) => {
      const { where, values } = rowsOfProjects(table, world.projectIds);
      return { table, sql: `SELECT id FROM ${table} WHERE ${where} ORDER BY id`, values };
    });
    const planOf = (sql: string, values: readonly ProjectDataValue[]) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...values)
        .map(({ detail }) => String(detail));
    for (const { table, sql, values } of [...completenessChecks(world.projectIds), ...rows]) {
      const plan = inExport(world.projectIds, () => planOf(sql, values));
      expect(
        plan.filter((step) => /^SCAN (?!json_each)/.test(step)),
        `${table}: ${sql}`,
      ).toEqual([]);
    }
  });
});

describe("an export that would leave rows out", () => {
  it("names the table, how many and which, writes no file, and changes nothing", () => {
    const evidence = rowsOf("evidence")[0]!;
    const other = world.projectIds.find((id) => id !== evidence.project_id)!;
    const folder = join(directory, "stopped");
    mkdirSync(folder);
    db.prepare("UPDATE evidence SET project_id = ? WHERE id = ?").run(other, evidence.id!);
    try {
      const changes = db.prepare("SELECT total_changes() AS n").get();
      expect(() =>
        world.store.writeProjectDataExport({ projectIds: world.projectIds }, join(folder, "export.json")),
      ).toThrow(
        expect.objectContaining({
          code: "export_incomplete",
          incomplete: expect.arrayContaining([{ table: "evidence", count: 1, ids: [evidence.id] }]),
        }),
      );
      expect(readdirSync(folder)).toEqual([]);
      expect(db.prepare("SELECT total_changes() AS n").get()).toEqual(changes);
    } finally {
      db.prepare("UPDATE evidence SET project_id = ? WHERE id = ?").run(evidence.project_id!, evidence.id!);
    }
  });
});
