// node docs/experiments/exit-open-requests/run-index.mjs
// What the unique index needs: requests consolidated first, and a spelling that makes NULL one scope.
import {
  attempt,
  consolidation,
  CONSOLIDATIONS,
  INDEXES,
  indexesOf,
  judgeConsolidation,
  judgeIndex,
  onTable,
  openRow,
  SETTLED,
  TARGETS,
} from "./index.mjs";
import { at, Report } from "./report.mjs";
import { insertRow, TABLE } from "./world.mjs";

const report = new Report("index");
const chosen = INDEXES.expression;

at("order");
for (const scope of ["a project", "all projects"]) {
  onTable((db, p1) => {
    const id = scope === "a project" ? p1 : null;
    insertRow(db, openRow("old", id, { status: "processing", asked: 1, read: 9 }));
    insertRow(db, openRow("new", id, { asked: 5 }));
    const before = attempt(() => db.exec(chosen[0]));
    console.log(`  ${scope}, index before: ${before}`);
    report.check(
      `${scope}: the index fails on two open requests`,
      before.startsWith("UNIQUE constraint failed"),
      before,
    );
    db.exec(CONSOLIDATIONS[SETTLED]);
    const after = attempt(() => db.exec(chosen[0]));
    report.check(`${scope}: it succeeds after the consolidation`, after === "accepted", after);
  });
}

at("spellings");
const EXPECTED_BROKEN = {
  naive: ["two open of all projects are refused", "a scope is project_id, not scope_type"],
  text: ["no project id can stand for all projects"],
  expression: [],
  pair: [],
};
for (const [name, statements] of Object.entries(INDEXES)) {
  const broken = Object.entries(judgeIndex(statements)).filter(([, holds]) => !holds);
  const found = broken.map(([property]) => property);
  console.log(`  ${name}: ${found.length === 0 ? "holds every property" : `breaks: ${found.join("; ")}`}`);
  report.check(`${name}: breaks what is expected`, found.join() === EXPECTED_BROKEN[name].join(), found);
}

at("consolidation");
for (const [name, target] of Object.entries(TARGETS)) {
  for (const [property, holds] of Object.entries(judgeConsolidation(consolidation(target), target))) {
    report.check(`${name}, consolidation over 300 random tables: ${property}`, holds);
  }
}
for (const [property, holds] of Object.entries(
  judgeIndex(indexesOf(TARGETS.knowledge_candidate).expression, TARGETS.knowledge_candidate),
)) {
  report.check(`knowledge_candidate, the index: ${property}`, holds);
}

at("plans");
const plan = (db, sql) =>
  db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all()
    .map((row) => row.detail)
    .join(" | ");
const OPEN = "status IN ('pending', 'processing')";
const seeks = {
  expression: `SELECT id FROM ${TABLE} INDEXED BY one_open WHERE COALESCE(project_id, 0) = COALESCE(?, 0) AND ${OPEN}`,
  pair: `SELECT id FROM ${TABLE} INDEXED BY one_open_all WHERE (project_id IS NULL) = 1 AND project_id IS NULL AND ${OPEN}`,
};
for (const [name, sql] of Object.entries(seeks)) {
  onTable((db) => {
    for (const statement of INDEXES[name]) db.exec(statement);
    const detail = plan(db, sql);
    console.log(`  ${name}: ${detail}`);
    report.check(`${name}: finding the open request of a scope is one seek`, /^SEARCH .*one_open/.test(detail), detail);
  });
}
onTable((db) => {
  for (const statement of chosen) db.exec(statement);
  const bound = attempt(() => db.prepare(seeks.expression.replace(OPEN, "status IN (?, ?)")));
  console.log(`  statuses bound as parameters: ${bound}`);
  report.check("bound statuses cannot use the partial index", bound === "no query solution", bound);
  const own = `SELECT id FROM ${TABLE} INDEXED BY idx_${TABLE}_scope
    WHERE project_id IS ? AND ${OPEN} ORDER BY requested_at DESC, walk_seq DESC LIMIT 1`;
  const detail = plan(db, own);
  console.log(`  the read of today's create: ${detail}`);
  report.check("today's read of the open request keeps its index", detail.includes(`idx_${TABLE}_scope`), detail);
});

at("deleting a project");
onTable((db) => {
  // SET NULL only fires with foreign keys on, which a transaction cannot switch: the same UPDATE stands for it.
  for (const statement of chosen) db.exec(statement);
  insertRow(db, openRow("one", "p2"));
  insertRow(db, openRow("every", null));
  const answer = attempt(() => db.exec(`UPDATE ${TABLE} SET project_id = NULL WHERE project_id = 'p2'`));
  console.log(`  ON DELETE SET NULL beside an open request for all projects: ${answer}`);
  report.check(
    "SET NULL can meet the all-projects request, so a deletion removes requests first",
    answer !== "accepted",
  );
});
report.finish();
