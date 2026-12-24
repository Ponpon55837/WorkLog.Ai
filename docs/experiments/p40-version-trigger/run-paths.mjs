// A. Every statement of the baseline that writes the five tables (git grep on the baseline commit), and how many
// versions one product operation gives one row: with prev = "the version before", every one but the last is a version
// no other computer has seen.
import { execFileSync } from "node:child_process";
import { TABLES, side } from "./designs.mjs";
import { ROOT, WorkIntelligenceStore, check, expect, finalize, finish, knowledge, newMachine, open } from "./lib.mjs";

const BASE = "30d3c955d59b61ec116296dbfa428c51a5af3133";
const grep = (pattern) =>
  execFileSync("git", ["grep", "-nE", pattern, BASE, "--", ":(glob)packages/*/src/**", ":(glob)apps/*/src/**"], { cwd: ROOT, encoding: "utf8" })
    .trim()
    .split("\n")
    .map((line) => {
      const [, file, number, text] = /^[0-9a-f]+:([^:]+):(\d+):(.*)$/.exec(line);
      return { file: file.split("/").at(-1), number: Number(number), text };
    })
    .filter(({ text }) => !/^\s*(\*|\/\/|\/\*\*)/.test(text));
const VERB = "(INSERT( OR [A-Z]+)? INTO|REPLACE INTO|UPDATE( OR [A-Z]+)?|DELETE FROM)";

const named = grep(`${VERB} +(${TABLES.join("|")})\\b`);
const kindOf = ({ file }) => (file === "schema-migrations.ts" ? "migration" : "running");
console.log("statements that name the table (running code / migrations and their triggers)");
const counts = {};
for (const table of TABLES) {
  const own = named.filter(({ text }) => new RegExp(`(INTO|UPDATE( OR [A-Z]+)?|FROM) +${table}\\b`).test(text));
  counts[table] = {
    write: own.filter((each) => kindOf(each) === "running" && !each.text.includes("DELETE FROM")).length,
    remove: own.filter((each) => kindOf(each) === "running" && each.text.includes("DELETE FROM")).length,
    migration: own.filter((each) => kindOf(each) === "migration").length,
  };
  console.log(`  ${table.padEnd(18)} INSERT/UPDATE ${counts[table].write}, DELETE ${counts[table].remove}, migrations ${counts[table].migration}`);
}
// Statements built from a variable, read by hand: which of the five they can write.
const BUILT = {
  "backup.ts": "none (paths of project_location columns)",
  "database-redaction.ts": "sessions, knowledge, session_decisions, outstanding_items, knowledge_pages (db:redact)",
  "page-anchors.ts": "none (temporary table)",
  "project-data-transfer.ts": "all five (import: add and update)",
  "project-deletion-service.ts": "none (request and candidate tables)",
  "request-merge.ts": "none (request tables)",
  "schema-migrations.ts": "the stamp triggers and the walk_seq backfill",
  "stored-time-hashes.ts": "any table, in a savepoint that is rolled back, with its triggers dropped",
  "stored-times.ts": "all five (time respelling at an upgrade)",
};
const built = grep(`${VERB} +"?\\$\\{`);
console.log("\nstatements whose table is a variable");
for (const file of [...new Set(built.map((each) => each.file))])
  console.log(`  ${file}: ${built.filter((each) => each.file === file).map(({ number }) => number).join(", ")} -> ${BUILT[file]}`);
check("every file with a built statement is classified", built.every(({ file }) => BUILT[file]));

const machine = newMachine("paths");
const { store, root } = machine;
const at = (minutes) => new Date(Date.UTC(2030, 0, 1) + minutes * 60_000).toISOString();
const steps = { outcomes: ["Fictional."], scope: ["src"], verification: ["Checked."] };
store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
store.close();
const db = open(machine.file);
side.install(db, "A");
db.exec(`CREATE TABLE version_log (tbl, id, n);
  CREATE TRIGGER log_versions AFTER UPDATE ON row_versions WHEN NEW.ver_n > OLD.ver_n BEGIN
    INSERT INTO version_log VALUES (NEW.tbl, NEW.id, NEW.ver_n); END;
  CREATE TRIGGER log_first AFTER INSERT ON row_versions BEGIN INSERT INTO version_log VALUES (NEW.tbl, NEW.id, 1); END`);
machine.store = new WorkIntelligenceStore(machine.file);
const product = machine.store;

const most = [];
function operation(name, run) {
  db.exec("DELETE FROM version_log");
  const result = run();
  if (/skipped|not_found|invalid|conflict|refused/.test(result.outcome ?? "")) throw new Error(`${name}: ${JSON.stringify(result).slice(0, 300)}`);
  const rows = db.prepare("SELECT tbl, COUNT(*) AS given, id FROM version_log GROUP BY tbl, id").all();
  const perTable = TABLES.flatMap((table) => {
    const own = rows.filter(({ tbl }) => tbl === table).map(({ given }) => given);
    return own.length > 0 ? [`${table}: ${own.length} row(s), at most ${Math.max(...own)} each`] : [];
  });
  const highest = Math.max(0, ...rows.map(({ given }) => given));
  most.push({ name, highest });
  console.log(`  ${highest > 1 ? "**" : "  "} ${name.padEnd(48)} ${perTable.join("; ") || "no version"}`);
  return result;
}
console.log("\nversions given by one product operation (** more than one for one row)");
const first = operation("finalizeSession, new record", () => finalize(machine, "one", { completedAt: at(1) }));
operation("finalizeSession, start record", () => finalize(machine, "two", { completedAt: undefined, verification: { status: "in_progress" }, workSummary: undefined }));
operation("finalizeSession, completes the start record", () => finalize(machine, "two", { completedAt: at(3) }));
const note = operation("recordKnowledge", () => knowledge(machine, "note", { sessionId: first.id }));
operation("finalizeSession that applies Knowledge", () => finalize(machine, "three", { completedAt: at(4), appliedKnowledgeIds: [note.id] }));
operation("updateSessionTitle", () => product.updateSessionTitle({ sessionId: first.id, title: "Another title" }));
operation("updateSessionSummary", () => product.updateSessionSummary({ sessionId: first.id, idempotencyKey: "s", summary: "Another summary." }));
operation("updateSessionWorkSummary", () =>
  product.updateSessionWorkSummary({ sessionId: first.id, idempotencyKey: "w", workSummary: { ...steps, decisions: ["Keep it dry.", "Another."], nextSteps: ["Measure one.", "Another."] } }));
operation("updateSessionMetadata: files, commit and times", () =>
  product.updateSessionMetadata({ sessionId: first.id, changedFiles: ["src/a.ts"], git: { commitSha: "a".repeat(40), branch: "main" }, startedAt: at(0), completedAt: at(2), verification: { status: "failed" } }));
operation("saveSessionEdits: title, summary, work summary", () => {
  const { writeRevision } = product.getSessionDetail(first.id).session;
  return expect(product.saveSessionEdits({ sessionId: first.id, idempotencyKey: "e", title: "Third title", summary: "Third summary.", workSummary: { nextSteps: ["Third step."] }, verification: { status: "passed" }, baseVersion: writeRevision }), "session_edits_saved");
});
operation("updateKnowledge: text", () => expect(product.updateKnowledge({ projectRoot: root, knowledgeId: note.id, body: "Another body." }), "knowledge_updated"));
operation("updateKnowledge: confirm", () => product.updateKnowledge({ projectRoot: root, knowledgeId: note.id, confirm: true }));
operation("recordKnowledge that supersedes", () => knowledge(machine, "newer", { supersedes: note.id }));
operation("reviewSessionDecision", () => {
  const { items } = product.listSessionDecisions({});
  return product.reviewSessionDecision({ projectRoot: root, decisionId: items[0].id, reviewStatus: "confirmed" });
});
operation("updateOutstandingItemStatus", () => {
  const { items } = product.listOutstandingItems({});
  return product.updateOutstandingItemStatus(items[0].id, "completed");
});
const sections = [{ heading: "Fictional", content: "Fictional text.", sourceSessionIds: [first.id] }];
operation("saveKnowledgePage", () => expect(product.saveKnowledgePage({ projectRoot: root, slug: "architecture", idempotencyKey: "p", sections, checkedThroughSessionId: undefined }), "knowledge_page_saved"));
finalize(machine, "later", { completedAt: at(9) });
const later = product.getKnowledgePageContext({ projectRoot: root, slug: "architecture" });
operation("markKnowledgePageChecked", () =>
  product.markKnowledgePageChecked({ projectRoot: root, slug: "architecture", reviewToken: later.reviewToken, throughSessionId: later.sessions?.at(-1)?.id }));
operation("setSessionVoid", () => product.setSessionVoid({ sessionId: first.id, voided: true, reason: "Fictional." }));
operation("deleteSession", () => product.deleteSession(first.id));
product.close();
db.close();

const several = most.filter(({ highest }) => highest > 1);
console.log(`\n${several.length} of ${most.length} operations give one row more than one version in one transaction`);
check("the log saw versions", most.filter(({ highest }) => highest === 1).length > 5);
check("deleteSession gives none", most.at(-1).highest === 0);
finish();
