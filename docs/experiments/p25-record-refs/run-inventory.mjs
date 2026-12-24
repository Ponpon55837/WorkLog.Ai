// node run-inventory.mjs: every column of the real schema that can name another record, against the table of the spec;
// the plans of the reverse lookups the product already runs; and the source scans the spec asks for.
import { execFileSync } from "node:child_process";
import console from "node:console";
import process from "node:process";
import { World } from "./world.mjs";

const world = new World();
const { db } = world;
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const grep = (pattern, ...paths) => {
  try {
    return execFileSync("git", ["grep", "-nE", pattern, "--", ...paths], { cwd: root, encoding: "utf8" })
      .trim()
      .split("\n");
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
};

// 1. Columns, by name. Framework, search, and audit-only tables are left out by hand, each for its reason.
const own = /^(projection_|record_|change_|search_|related_work_|schema_|database_|sqlite_)/; // Derived or the framework's.
const inSpec = new Set(
  `knowledge.session_id knowledge.supersedes_id knowledge.last_confirmed_session_id knowledge_pages.sections_json
   report_summaries.source_session_ids_json knowledge_candidates.session_id knowledge_feedback.session_id
   session_links.session_id session_links.related_session_id outstanding_items.source_session_id outstanding_items.text
   outstanding_item_events.actor_session_id outstanding_cleanup_proposal_evidence.session_id`.split(/\s+/),
);
const others = [];
for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all()) {
  if (own.test(name)) continue;
  const led = new Set(
    db
      .prepare("SELECT i.name FROM pragma_index_list(?) l, pragma_index_info(l.name) i WHERE i.seqno = 0")
      .all(name)
      .map((row) => row.name),
  );
  const parents = new Set(
    db
      .prepare('SELECT "from" AS c FROM pragma_foreign_key_list(?)')
      .all(name)
      .map((row) => row.c),
  );
  for (const column of db.prepare("SELECT name FROM pragma_table_info(?)").all(name)) {
    const names = /_id$|_ids_json$|^review_basis_json$|^sections_json$|_by_id$/.test(column.name);
    if (!names || /^(project_id|external_session_id)$/.test(column.name) || inSpec.has(`${name}.${column.name}`))
      continue;
    others.push(
      `${name}.${column.name}${led.has(column.name) ? " [index]" : ""}${parents.has(column.name) ? " [fk]" : ""}`,
    );
  }
}
console.log(
  `columns that name another record and are not in the spec's table (${others.length}):\n  ${others.join("\n  ")}`,
);

// 2. Reverse lookups of the product: where, the clause, and what SQLite does with it.
const lookups = [
  [
    "knowledge_candidates",
    "session_id = ?",
    "UPDATE knowledge_candidates SET session_id = NULL WHERE session_id = \\?",
  ],
  ["knowledge", "last_confirmed_session_id = ?", "WHERE last_confirmed_session_id = \\?"],
  ["knowledge_pages", "checked_through_session_id = ?", "WHERE checked_through_session_id = \\?"],
  ["knowledge_pages", "project_id = ? AND review_basis_json IS NOT NULL", "review_basis_json IS NOT NULL"],
  [
    "agent_review_request_items",
    "source_session_id = ? AND item_kind = 'decision'",
    "WHERE source_session_id = \\? AND item_kind",
  ],
];
console.log("reverse lookups in the product:");
for (const [table, where, pattern] of lookups) {
  const bound = Array.from(where.matchAll(/\?/g), () => "x");
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM ${table} WHERE ${where}`).all(...bound);
  const [found = "NOT FOUND"] = grep(pattern, "packages/storage/src/*.ts").filter(
    (line) => !line.includes("migrations"),
  );
  console.log(`  ${table}: ${plan.map((row) => row.detail).join("; ")}\n    ${found.split(":").slice(0, 2).join(":")}`);
  if (found === "NOT FOUND") process.exitCode = 1;
}

// 3. Source scans. The three owner tables must have no REPLACE: it deletes without the DELETE trigger.
const scans = {
  "REPLACE on an owner table": grep(
    "REPLACE INTO (knowledge_pages|report_summaries|outstanding_items)",
    "packages/*/src",
    "apps/*/src",
  ),
  "record_refs outside this folder": grep("record_refs", "packages/*/src", "apps/*/src"),
};
for (const [name, found] of Object.entries(scans)) {
  console.log(`${name}: ${found.length}`);
  if (found.length) process.exitCode = 1;
}
world.close();
