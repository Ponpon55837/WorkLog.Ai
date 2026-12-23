// The unique index and the statement that must run before it, as SQL on the product's own tables, and what each must hold.
import { consolidate, CONSOLIDATED, CONSOLIDATED_STATUS, OPEN_STATUSES } from "./merge.mjs";
import { randomOf } from "./sequences.mjs";
import { CANDIDATES, insertRow, ProductMachine, rowsIn, TABLE, withoutOpenIndex } from "./world.mjs";

/** The two tables batch b3 gives the index: which statuses are open, and what the others of a scope become. */
export const TARGETS = Object.fromEntries(
  Object.entries({ metadata_backfill: TABLE, knowledge_candidate: CANDIDATES }).map(([name, table]) => [
    name,
    { table, open: OPEN_STATUSES[name], closed: CONSOLIDATED_STATUS[name], allProjects: table === TABLE },
  ]),
);
const openSql = ({ open }) => `status IN (${open.map((status) => `'${status}'`).join(", ")})`;

/** Candidate spellings. `text` and `naive` are here to fail. */
export const indexesOf = (target) => {
  const [on, open] = [`ON ${target.table}`, openSql(target)];
  return {
    naive: [`CREATE UNIQUE INDEX one_open ${on}(project_id) WHERE ${open}`],
    text: [`CREATE UNIQUE INDEX one_open ${on}(COALESCE(project_id, '')) WHERE ${open}`],
    // project_id has TEXT affinity, so no stored id is ever the integer 0.
    expression: [`CREATE UNIQUE INDEX one_open ${on}(COALESCE(project_id, 0)) WHERE ${open}`],
    pair: [
      `CREATE UNIQUE INDEX one_open ${on}(project_id) WHERE ${open}`,
      `CREATE UNIQUE INDEX one_open_all ${on}((project_id IS NULL)) WHERE project_id IS NULL AND ${open}`,
    ],
  };
};
export const INDEXES = indexesOf(TARGETS.metadata_backfill);

const READ_LAST = "status = 'processing' DESC, started_at DESC, requested_at DESC, id DESC";
const CREATED_LAST = "requested_at DESC, id DESC";
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/**
 * `keep` orders the open requests of one scope, the kept one first. PARTITION BY puts the NULL ids in one partition.
 * Window sort, O(k log k) for k open requests.
 */
export const consolidation = (target, { keep = CREATED_LAST, closed = target.closed, completedAt = "NULL" } = {}) => `
  UPDATE ${target.table} SET status = '${closed}', completed_at = ${completedAt}, failure_reason = '${CONSOLIDATED}'
  WHERE id IN (SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY ${keep}) AS place
    FROM ${target.table} WHERE ${openSql(target)}) WHERE place > 1)`;

/** The choices compared for the backfill table; the last but one is the settled one. */
const backfill = TARGETS.metadata_backfill;
export const CONSOLIDATIONS = {
  "keep read last, close as failed": consolidation(backfill, { keep: READ_LAST }),
  "keep read last, close as cancelled": consolidation(backfill, {
    keep: READ_LAST,
    closed: "cancelled",
    completedAt: NOW,
  }),
  "keep created last, close as failed": consolidation(backfill),
  "keep created last, close as cancelled": consolidation(backfill, { closed: "cancelled", completedAt: NOW }),
};
export const SETTLED = "keep created last, close as failed";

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
    for (const { table } of Object.values(TARGETS)) withoutOpenIndex(shared.db, table);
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
export function judgeIndex(statements, target = backfill) {
  const insert = (...rows) =>
    onTable((db, p1) => {
      for (const sql of statements) db.exec(sql);
      const answers = rows.map((make) => attempt(() => insertRow(db, make(p1), "[]", target.table)));
      return answers.at(-1);
    });
  const refused = (answer) => answer.startsWith("UNIQUE constraint failed");
  const pairs = target.open.flatMap((left) => target.open.map((right) => [left, right]));
  const everyTable = {
    "two open of one project are refused": pairs.every(([left, right]) =>
      refused(
        insert(
          (p1) => openRow("a", p1, { status: left }),
          (p1) => openRow("b", p1, { status: right }),
        ),
      ),
    ),
    "closed requests of one project are not limited":
      insert(
        (p1) => openRow("a", p1, { status: "cancelled" }),
        (p1) => openRow("b", p1, { status: target.closed }),
        (p1) => openRow("c", p1, { status: "completed" }),
        (p1) => openRow("d", p1),
      ) === "accepted",
  };
  if (!target.allProjects) return everyTable;
  return {
    ...everyTable,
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

/** Random tables: `sql` leaves the scopes the index accepts, and exactly the rows the one consolidation leaves. */
export function judgeConsolidation(sql, target = backfill, tables = 300) {
  const random = randomOf(659);
  const below = (count) => Math.floor(random() * count);
  const pick = (list) => list[below(list.length)];
  const seen = { doubled: 0, refused: 0, differs: 0, rewrites: 0 };
  for (let table = 0; table < tables; table += 1) {
    onTable((db, p1) => {
      for (let count = below(7); count > 0; count -= 1) {
        const status = pick([...target.open, ...target.open, "cancelled", "completed"]);
        // Few distinct minutes, so ties are common.
        const read = status === "processing" || status === "failed" ? 10 + below(4) : null;
        const scope = pick(target.allProjects ? [p1, "p2", null, null] : [p1, p1, "p2"]);
        const row = openRow(`r${count}-${below(99)}`, scope, { status, asked: below(4), read });
        insertRow(db, row, "[]", target.table);
      }
      const expected = consolidate(target.open, target.closed, rowsIn(db, target.table));
      db.exec(sql);
      const after = rowsIn(db, target.table);
      const scopes = after
        .filter((row) => target.open.includes(row.status))
        .map((row) => JSON.stringify(row.projectId));
      seen.doubled += new Set(scopes).size !== scopes.length;
      seen.refused += attempt(() => db.exec(indexesOf(target).expression[0])) !== "accepted";
      seen.differs += JSON.stringify(after) !== JSON.stringify(expected);
      seen.rewrites += db.prepare(sql).run().changes > 0;
    });
  }
  return {
    "every scope holds at most one": seen.doubled === 0,
    "the index is accepted afterwards": seen.refused === 0,
    "the same rows as the one consolidation": seen.differs === 0,
    "a second run writes nothing": seen.rewrites === 0,
  };
}
