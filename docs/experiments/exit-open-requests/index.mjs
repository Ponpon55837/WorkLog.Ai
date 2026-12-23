// The unique index and the statement that must run before it, as SQL on the product's own table, and what each must hold.
import { Machine } from "./model.mjs";
import { randomOf } from "./sequences.mjs";
import { doubledScopes } from "./truth.mjs";
import { insertRow, ProductMachine, rowsIn, TABLE, withoutOpenIndex } from "./world.mjs";

const OPEN = "status IN ('pending', 'processing')";

/** Candidate spellings. `text` and `naive` are here to fail. */
export const INDEXES = {
  naive: [`CREATE UNIQUE INDEX one_open ON ${TABLE}(project_id) WHERE ${OPEN}`],
  text: [`CREATE UNIQUE INDEX one_open ON ${TABLE}(COALESCE(project_id, '')) WHERE ${OPEN}`],
  // project_id has TEXT affinity, so no stored id is ever the integer 0.
  expression: [`CREATE UNIQUE INDEX one_open ON ${TABLE}(COALESCE(project_id, 0)) WHERE ${OPEN}`],
  pair: [
    `CREATE UNIQUE INDEX one_open ON ${TABLE}(project_id) WHERE ${OPEN}`,
    `CREATE UNIQUE INDEX one_open_all ON ${TABLE}((project_id IS NULL)) WHERE project_id IS NULL AND ${OPEN}`,
  ],
};

/** The reason an upgrade writes; the text is a proposal. */
const REASON = "another open request of this scope was kept by the upgrade";

/**
 * `keep` orders the open requests of one scope, the kept one first. PARTITION BY puts the NULL ids in one partition.
 * Window sort, O(k log k) for k open requests. The product's time-out step runs before it.
 */
const consolidation = (keep, status = "failed", completedAt = "NULL") => `
  UPDATE ${TABLE} SET status = '${status}', completed_at = ${completedAt}, failure_reason = '${REASON}'
  WHERE id IN (SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY ${keep}) AS place
    FROM ${TABLE} WHERE ${OPEN}) WHERE place > 1)`;

const READ_LAST = "status = 'processing' DESC, started_at DESC, requested_at DESC, id DESC";
const CREATED_LAST = "requested_at DESC, id DESC";
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
export const CONSOLIDATIONS = {
  "keep read last, close as failed": consolidation(READ_LAST),
  "keep read last, close as cancelled": consolidation(READ_LAST, "cancelled", NOW),
  "keep created last, close as failed": consolidation(CREATED_LAST),
  "keep created last, close as cancelled": consolidation(CREATED_LAST, "cancelled", NOW),
};
export const RECOMMENDED = "keep read last, close as failed";

const at = (minute) => new Date(Date.UTC(2030, 0, 1, 7, minute)).toISOString();
export function openRow(id, projectId, { status = "pending", asked = 0, read = null, ...rest } = {}) {
  const startedAt = read === null ? null : at(read);
  const times = { requestedAt: at(asked), startedAt, completedAt: null };
  return { id, key: `key-${id}`, projectId, status, ...times, reason: null, ...rest };
}

let shared;
/** Runs `use` on the product's schema with two projects, one of them named by a text a sentinel could be, and undoes it. */
export function onTable(use) {
  if (!shared) {
    shared = new ProductMachine();
    shared.addProject("p1");
    shared.db.exec("PRAGMA foreign_keys = OFF");
    withoutOpenIndex(shared.db);
  }
  shared.db.exec("BEGIN");
  try {
    return use(shared.db, shared.projects.p1.id);
  } finally {
    shared.db.exec("ROLLBACK");
  }
}

export function attempt(run) {
  try {
    run();
    return "accepted";
  } catch (error) {
    return error.message;
  }
}

/** Each property of the index, with whether `statements` hold it. */
export function judgeIndex(statements) {
  const insert = (...rows) =>
    onTable((db, p1) => {
      for (const sql of statements) db.exec(sql);
      const answers = rows.map((make) => attempt(() => insertRow(db, make(p1))));
      return answers.at(-1);
    });
  const refused = (answer) => answer.startsWith("UNIQUE constraint failed");
  return {
    "two open of one project are refused": refused(
      insert(
        (p1) => openRow("a", p1),
        (p1) => openRow("b", p1, { status: "processing", read: 1 }),
      ),
    ),
    "two open of all projects are refused": refused(
      insert(
        () => openRow("a", null),
        () => openRow("b", null, { status: "processing", read: 1 }),
      ),
    ),
    "a scope is project_id, not scope_type": refused(
      insert(
        () => openRow("a", null),
        () => openRow("b", null, { scopeType: "project" }),
      ),
    ),
    "all projects beside one project is accepted":
      insert(
        (p1) => openRow("a", p1),
        () => openRow("b", null),
      ) === "accepted",
    "closed requests are not limited":
      insert(
        () => openRow("a", null, { status: "cancelled" }),
        () => openRow("b", null, { status: "failed" }),
        () => openRow("c", null),
      ) === "accepted",
    "no project id can stand for all projects": ["", "0", "null"].every(
      (id) =>
        insert(
          () => openRow("a", id),
          () => openRow("b", null),
        ) === "accepted",
    ),
  };
}

/** Random tables: `sql` leaves the scopes the index accepts, and exactly the rows the model's upgrade leaves. */
export function judgeConsolidation(sql, tables = 300) {
  const random = randomOf(659);
  const below = (count) => Math.floor(random() * count);
  let doubled = 0;
  let refused = 0;
  let differs = 0;
  let rewrites = 0;
  for (let table = 0; table < tables; table += 1) {
    onTable((db, p1) => {
      for (let count = below(7); count > 0; count -= 1) {
        const status = ["pending", "processing", "processing", "cancelled", "completed"][below(5)];
        // Few distinct minutes, so ties are common.
        const read = status === "processing" ? 10 + below(4) : null;
        const ids = [p1, "p2", null, null];
        insertRow(db, openRow(`r${count}-${below(99)}`, ids[below(4)], { status, asked: below(4), read }));
      }
      const model = new Machine(rowsIn(db), false);
      model.upgrade(Date.parse(at(20)));
      db.exec(sql);
      const after = rowsIn(db);
      doubled += doubledScopes(after).length > 0;
      refused += INDEXES.expression.some((index) => attempt(() => db.exec(index)) !== "accepted");
      differs += JSON.stringify(after) !== JSON.stringify(model.rows());
      rewrites += db.prepare(sql).run().changes > 0;
    });
  }
  return {
    "every scope holds at most one": doubled === 0,
    "the index is accepted afterwards": refused === 0,
    "the same rows as the model's upgrade": differs === 0,
    "a second run writes nothing": rewrites === 0,
  };
}
