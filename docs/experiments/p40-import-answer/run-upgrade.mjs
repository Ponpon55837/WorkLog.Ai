// F. The oldest supported database upgraded by the product, then the recompute of the whole table; and the upgrade step
// that calls the archive function of a later product.
//   node run-upgrade.mjs
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { flag, lib, mismatches, rederive, settle, unlikeReports, versions } from "./lab.mjs";
import { RULES } from "./rule.mjs";

const { check, finish } = lib;
const FIXTURES = join(lib.ROOT, "tests/fixtures/upgrade");
let made = 0;
/** A copy of the sample, changed as `prepare` says while it is still of its old version. */
function sample(version, prepare = () => {}) {
  const file = join(lib.scratch, `upgrade-${(made += 1)}.sqlite`);
  copyFileSync(join(FIXTURES, `schema-${version}.sqlite`), file);
  const db = new DatabaseSync(file);
  prepare(db);
  db.close();
  return file;
}
const copyRow = (db, from, fields) => {
  const row = { ...db.prepare("SELECT * FROM knowledge WHERE id = ?").get(from), ...fields };
  db.prepare(`INSERT INTO knowledge (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
};
/** Three rows of one chain, all active, as a database from before one version was left active can hold them. */
const chain = (db) => {
  const { id } = db.prepare("SELECT id FROM knowledge ORDER BY id LIMIT 1").get();
  const ids = ["one", "two", "three"].map((name) => `00000000-0000-4000-8000-${name.padEnd(12, "0").replace(/[^0-9a-f]/g, "0")}`).map((each, at) => each.slice(0, -1) + (at + 1));
  ids.forEach((each, at) => copyRow(db, id, { id: each, title: `Chain ${at}`, status: "active", supersedes_id: ids[at - 1] ?? null, last_confirmed_at: null, last_confirmed_session_id: null, ...("content_fingerprint" in db.prepare("SELECT * FROM knowledge LIMIT 1").get() ? { content_fingerprint: each } : {}), ...("idempotency_key" in db.prepare("SELECT * FROM knowledge LIMIT 1").get() ? { idempotency_key: each } : {}) }));
};
/** Upgrades, installs the versions and the flag as the new migration would, and recomputes every row. */
function upgrade(file) {
  flag.start(RULES.answer, undefined, "own");
  const store = new lib.WorkIntelligenceStore(file);
  const { db } = store;
  versions.install(db, "A", { base: () => ({ A: 1 }) });
  flag.install(db);
  const ids = db.prepare("SELECT id FROM knowledge").all().map(({ id }) => id);
  const before = JSON.stringify(versions.vectorsOf(db).entries().toArray());
  const held = settle(db, ids).changed.length;
  const confirmations = rederive(db, ids);
  const answer = {
    rows: ids.length, active: db.prepare("SELECT COUNT(*) AS n FROM knowledge WHERE status = 'active'").get().n, confirmed: db.prepare("SELECT COUNT(*) AS n FROM knowledge WHERE last_confirmed_at IS NOT NULL").get().n,
    feedback: db.prepare("SELECT COUNT(*) AS n FROM knowledge_feedback").get().n, held, confirmations: confirmations.length, first: confirmations[0], unlike: mismatches(db).length + unlikeReports(db).length, versions: before === JSON.stringify(versions.vectorsOf(db).entries().toArray()),
    chain: db.prepare("SELECT status FROM knowledge WHERE title LIKE 'Chain _' ORDER BY title").all().map(({ status }) => status).join(" "),
  };
  store.close();
  return answer;
}

for (const version of [31, 46]) {
  const answer = upgrade(sample(version));
  console.log(`schema ${version}: ${JSON.stringify(answer)}`);
  check(`schema ${version}: the recompute changes no row and gives no version`, answer.held + answer.confirmations + answer.unlike === 0 && answer.versions && answer.rows > 0);
}
{
  const answer = upgrade(sample(31, chain));
  console.log(`schema 31 with a chain of three active rows: ${answer.chain}; recompute ${answer.held}`);
  check("the upgrade step archives the chain, and the recompute has nothing to do", answer.chain === "archived archived active" && answer.held === 0);
}
{
  // The samples have no report, so the three columns are asked with three that an old product wrote: confirmed, applied, contradicted.
  const answer = upgrade(sample(31, (db) => {
    // Three copies of one item whose project has a Session: a report names a Session of its own project.
    const { id: from, project, session } = db.prepare("SELECT k.id, k.project_id AS project, s.id AS session FROM knowledge k JOIN sessions s ON s.project_id = k.project_id AND s.voided_at IS NULL ORDER BY k.id, s.id LIMIT 1").get();
    const at = "2026-01-02T00:00:00.000Z";
    ["manual_confirm", "applied", "contradicted"].forEach((kind, index) => {
      const by = kind === "manual_confirm" ? null : session;
      const id = `00000000-0000-4000-8000-00000000001${index}`;
      copyRow(db, from, { id, title: `Reported ${index}`, last_confirmed_at: null, last_confirmed_session_id: null, review_json: null, idempotency_key: id });
      db.prepare("INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at) VALUES (?, ?, ?, ?, ?, ?)").run(`00000000-0000-4000-8000-00000000000${index + 1}`, id, project, by, kind, at);
      if (kind === "contradicted") db.prepare("UPDATE knowledge SET review_json = ? WHERE id = ?").run(JSON.stringify({ reason: "contradicted", sessionId: by, at }), id);
      else db.prepare("UPDATE knowledge SET last_confirmed_at = ?, last_confirmed_session_id = ? WHERE id = ?").run(at, by, id);
    });
  }));
  console.log(`schema 31 with one report of each kind: ${answer.feedback} reports, ${answer.confirmed} confirmed; recompute ${answer.confirmations}`);
  check("with reports the recompute changes no row either", answer.feedback === 3 && answer.confirmed === 2 && answer.confirmations + answer.unlike === 0, JSON.stringify(answer.first));
}
{
  globalThis.newArchiveAtUpgrade = true;
  let error;
  try {
    upgrade(sample(31, chain));
  } catch (caught) {
    error = caught;
  }
  globalThis.newArchiveAtUpgrade = false;
  const causes = [];
  for (let at = error; at; at = at.cause) causes.push(at.message);
  console.log(`the step calls the new archive function: ${causes.at(-1) ?? "nothing failed"}`);
  check("wrong version, caught: the upgrade fails on the column that is not there yet", causes.some((each) => /status_overridden/.test(each)), causes.join(" <- "));
  check("the same step without a chain hides it: the sample alone does not catch this", (() => { globalThis.newArchiveAtUpgrade = true; try { upgrade(sample(31)); return true; } catch { return false; } finally { globalThis.newArchiveAtUpgrade = false; } })());
}
{
  // The comment of migration 48: a confirmation can be shown without its report.
  const answer = upgrade(sample(46, (db) => db.prepare("UPDATE knowledge SET last_confirmed_at = '2026-01-01T00:00:00.000Z' WHERE id = (SELECT id FROM knowledge WHERE last_confirmed_at IS NULL ORDER BY id LIMIT 1)").run()));
  console.log(`schema 46 with one confirmation that has no report: ${answer.confirmations} row changed, ${JSON.stringify(answer.first)}`);
  check("COUNTEREXAMPLE: the recompute takes that confirmation away", answer.confirmations === 1 && answer.first.next.at === null);
}
finish();
