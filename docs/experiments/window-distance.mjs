import assert from "node:assert/strict";
import console from "node:console";
import { existsSync, writeFileSync } from "node:fs";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

// Measures how close each fixed read window (docs/architecture.md, "有界查詢：固定視窗一覽") is to being hit.
// It reads only counts from a COPY of a database (never the live one) and prints ratios of
// (candidates per project) / (window size). Projects are labelled 專案 A, 專案 B, ... by Session count;
// no title, path or text column is selected.
// Usage: node docs/experiments/window-distance.mjs <copy of a database.sqlite> [new output.json]

const input = process.argv[2];
const output = process.argv[3];
assert(input, "Usage: node docs/experiments/window-distance.mjs <copy of a database.sqlite> [new output.json]");
assert(existsSync(input), "The database copy does not exist.");
assert(!output || !existsSync(output), "The output file must not exist yet.");

const database = new DatabaseSync(input, { readOnly: true });

const WINDOWS = [
  {
    id: "knowledge.appliesTo.scan",
    limit: 2000,
    sql: "SELECT project_id AS key, COUNT(*) AS n FROM knowledge WHERE applies_to_json <> '[]' GROUP BY project_id",
  },
  {
    id: "candidates.overlap (Knowledge)",
    limit: 1000,
    sql: "SELECT project_id AS key, COUNT(*) AS n FROM knowledge WHERE status IN ('active', 'archived') GROUP BY project_id",
  },
  {
    id: "candidates.overlap (candidates)",
    limit: 1000,
    sql: "SELECT project_id AS key, COUNT(*) AS n FROM knowledge_candidates WHERE status IN ('proposed', 'rejected') GROUP BY project_id",
  },
  {
    id: "outstanding.relatedPending",
    limit: 2000,
    sql: "SELECT project_id AS key, COUNT(*) AS n FROM outstanding_items WHERE status = 'pending' GROUP BY project_id",
  },
  {
    id: "knowledge.breadth",
    limit: 200,
    sql: "SELECT project_id AS key, COUNT(*) AS n FROM sessions WHERE voided_at IS NULL GROUP BY project_id",
  },
  {
    id: "report.sessions (busiest calendar year)",
    limit: 200,
    sql: `SELECT key, MAX(n) AS n FROM (
            SELECT project_id AS key, strftime('%Y', completed_at) AS year, COUNT(*) AS n
            FROM sessions WHERE voided_at IS NULL GROUP BY project_id, year
          ) GROUP BY key`,
  },
  {
    id: "page.versions (largest page)",
    limit: 50,
    sql: `SELECT key, MAX(n) AS n FROM (
            SELECT project_id AS key, page_id, COUNT(*) AS n FROM knowledge_page_versions GROUP BY project_id, page_id
          ) GROUP BY key`,
  },
  {
    id: "knowledge.feedbackHistory (largest record)",
    limit: 100,
    sql: `SELECT key, MAX(n) AS n FROM (
            SELECT k.project_id AS key, f.knowledge_id, COUNT(*) AS n
            FROM knowledge_feedback f JOIN knowledge k ON k.id = f.knowledge_id GROUP BY k.project_id, f.knowledge_id
          ) GROUP BY key`,
  },
  {
    id: "knowledge.auditHistory (largest record)",
    limit: 200,
    sql: "SELECT key, MAX(n) AS n FROM (SELECT project_id AS key, knowledge_id, COUNT(*) AS n FROM knowledge_audit GROUP BY project_id, knowledge_id) GROUP BY key",
  },
  {
    id: "agentReview.reviewedKnowledge",
    limit: 200,
    sql: "SELECT project_id AS key, COUNT(*) AS n FROM agent_review_request_items WHERE item_kind = 'knowledge' AND outcome = 'applied' AND overturned_at IS NULL GROUP BY project_id",
  },
  {
    id: "page.list (all tracked projects)",
    limit: 200,
    sql: "SELECT 'all' AS key, COUNT(*) AS n FROM knowledge_pages k JOIN projects p ON p.id = k.project_id WHERE p.status = 'tracked'",
  },
  {
    id: "page.list (one project)",
    limit: 200,
    sql: "SELECT k.project_id AS key, COUNT(*) AS n FROM knowledge_pages k JOIN projects p ON p.id = k.project_id WHERE p.status = 'tracked' GROUP BY k.project_id",
  },
  {
    id: "candidates.decidedList",
    limit: 200,
    sql: "SELECT c.project_id AS key, COUNT(*) AS n FROM knowledge_candidates c JOIN projects p ON p.id = c.project_id WHERE p.status = 'tracked' AND c.reviewed_by = 'agent' AND c.status <> 'proposed' GROUP BY c.project_id",
  },
  {
    id: "candidates.pendingList",
    limit: 200,
    sql: "SELECT c.project_id AS key, COUNT(*) AS n FROM knowledge_candidates c JOIN projects p ON p.id = c.project_id WHERE p.status = 'tracked' AND c.status = 'proposed' GROUP BY c.project_id",
  },
];

const sessionCounts = database
  .prepare("SELECT project_id AS key, COUNT(*) AS n FROM sessions GROUP BY project_id ORDER BY n DESC, key")
  .all();
const labels = new Map(sessionCounts.map((row, index) => [row.key, `專案 ${String.fromCharCode(65 + (index % 26))}${index >= 26 ? Math.floor(index / 26) : ""}`]));

const results = [];
for (const window of WINDOWS) {
  let rows;
  try {
    rows = database.prepare(window.sql).all();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Only a missing table is an expected skip; any other SQL error is shown as it is.
    const skipped = /no such (table|column)/i.test(message)
      ? `${/no such table/i.test(message) ? "table" : "column"} not present in this schema (${message})`
      : `SQL error ${error?.code ?? error?.name ?? "unknown"}: ${message}`;
    results.push({ id: window.id, limit: window.limit, skipped });
    continue;
  }
  const ratios = rows
    .map((row) => ({ project: labels.get(row.key) ?? "(其他)", ratio: Number(row.n) / window.limit, count: Number(row.n) }))
    .sort((left, right) => right.ratio - left.ratio);
  results.push({
    id: window.id,
    limit: window.limit,
    projectsWithCandidates: ratios.length,
    maxRatio: ratios[0]?.ratio ?? 0,
    projectsOver50Percent: ratios.filter((entry) => entry.ratio > 0.5).length,
    projectsOver100Percent: ratios.filter((entry) => entry.ratio > 1).length,
    top: ratios.slice(0, 5),
  });
}
database.close();

console.log("window".padEnd(46), "limit".padStart(6), "max".padStart(8), ">50%".padStart(6), ">100%".padStart(6));
for (const entry of results) {
  if (entry.skipped) console.log(entry.id.padEnd(46), String(entry.limit).padStart(6), `skipped: ${entry.skipped}`);
  else {
    console.log(
      entry.id.padEnd(46),
      String(entry.limit).padStart(6),
      entry.maxRatio.toFixed(2).padStart(8),
      String(entry.projectsOver50Percent).padStart(6),
      String(entry.projectsOver100Percent).padStart(6),
    );
  }
}
if (output) writeFileSync(output, `${JSON.stringify({ projects: sessionCounts.length, results }, null, 2)}\n`);
