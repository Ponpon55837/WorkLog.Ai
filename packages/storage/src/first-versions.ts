import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow, VersionedTable } from "@work-intelligence/core";
import { importedGitFacts } from "./imported-git-facts.js";
import { NO_PARTS, storedSessionParts } from "./session-content.js";
import { linkPairKey, linkRowOf } from "./session-link-merge.js";
import { versionColumns, versionRank } from "./version-rank.js";

interface CountedContent {
  /** What the row says. */
  says: readonly string[];
  /** States kept as a time: only whether there is one. */
  states?: readonly string[];
}

/**
 * What the first count of a row is made from. Frozen: a code already given is never given anew, so a column added to
 * these tables later does not belong here, and a value that a later version respells only makes an order unknown.
 *
 * Left out are what differs between two computers that hold one row (the project, the address of an imported Session),
 * what a deletion empties, places in lists and derived values.
 */
const COUNTED_CONTENT: Readonly<Record<VersionedTable, CountedContent>> = {
  sessions: {
    says: [
      "title",
      "summary",
      "work_summary_json",
      "status",
      "execution_status",
      "completed_at",
      "commit_sha",
      "git_branch",
      "changed_files_json",
      "changed_files_provenance_json",
      "changed_file_changes_json",
      "changed_files_confirmed",
      "verification_json",
      "void_reason",
      "started_at",
      "agent_client",
      "agent_model",
    ],
    states: ["voided_at"],
  },
  evidence: {
    says: ["kind", "reference", "summary", "void_reason"],
    states: ["voided_at"],
  },
  session_links: {
    says: ["session_id", "related_session_id", "relation", "source"],
    states: ["removed_at", "changed_at"],
  },
  knowledge: {
    says: ["kind", "title", "body", "tags_json", "references_json", "status", "applies_to_json"],
  },
  session_decisions: {
    says: ["knowledge_id", "origin", "review_status", "reviewed_by", "review_reason"],
    states: ["reviewed_at"],
  },
  knowledge_pages: { says: ["title", "question"] },
  session_diagrams: {
    says: ["title", "kind", "format_version", "source", "void_reason"],
    states: ["voided_at"],
  },
  knowledge_candidates: {
    says: [
      "knowledge_id",
      "kind",
      "title",
      "body",
      "tags_json",
      "references_json",
      "applies_to_json",
      "rationale",
      "status",
      "reviewed_by",
      "review_reason",
    ],
  },
  outstanding_items: { says: ["status"] },
};

/** The one list whose order says nothing. */
const UNORDERED = "changed_files_provenance_json";
const ROWS_AT_ONCE = 500;

/** One text per JSON value, whatever the order of its keys. */
function spelled(value: unknown, unordered = false): string {
  if (Array.isArray(value)) {
    const items = value.map((item) => spelled(item));
    return `[${(unordered ? items.sort() : items).join(",")}]`;
  }
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const entries = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}:${spelled(item)}`);
  return `{${entries.sort().join(",")}}`;
}

function said(row: ProjectDataRow, column: string): string {
  const value = row[column] ?? null;
  if (typeof value !== "string" || !column.endsWith("_json")) return JSON.stringify(value);
  try {
    return spelled(JSON.parse(value), column === UNORDERED);
  } catch {
    return JSON.stringify(value);
  }
}

/**
 * The vector of a row whose changes were not counted: one change, by a code made from the row itself instead of a
 * computer's. The time is in it (`versionRank`), so a row changed back to what it said is another version; two copies
 * that an import brought together have one. Two that do not share a code say nothing of which came first. The row's ID
 * keeps a short text from being looked up by its code; a link has the pair instead, as two computers that link one pair
 * give it two IDs. `parts` is what a Session says beside its columns (`sessionParts`). A value an import reads in another
 * form counts in that form, so a file of the row gives the same code.
 */
export function firstVersion(table: VersionedTable, row: ProjectDataRow, parts = NO_PARTS): string {
  const { says, states = [] } = COUNTED_CONTENT[table];
  const read = importedGitFacts(table, row);
  const content = [
    ...says.map((column) => said(read, column)),
    ...states.map((column) => String(Boolean(row[column]))),
    ...(table === "sessions" ? [parts] : []),
    String(versionRank(table, row)),
  ];
  const identity = table === "session_links" ? linkPairKey(linkRowOf(row)) : row.id;
  const digest = createHash("sha256").update(JSON.stringify([table, identity, ...content]));
  return JSON.stringify({ [`~${digest.digest().subarray(0, 8).toString("base64url")}`]: 1 });
}

/** Gives every stored row its first count, a few at a time. The caller has taken the table's triggers away. */
export function writeFirstVersions(db: DatabaseSync, table: VersionedTable): void {
  const { says, states = [] } = COUNTED_CONTENT[table];
  const columns = [...new Set(["id", ...says, ...states, ...versionColumns(table)])].join(", ");
  const read = db.prepare(`SELECT rowid AS at, ${columns} FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`);
  const write = db.prepare(`UPDATE ${table} SET vv = ? WHERE rowid = ?`);
  let at = Number.MIN_SAFE_INTEGER;
  for (;;) {
    const rows = read.all(at, ROWS_AT_ONCE) as Array<ProjectDataRow & { at: number }>;
    for (const row of rows) {
      const parts = table === "sessions" ? storedSessionParts(db, String(row.id), row, ["origin"]) : undefined;
      write.run(firstVersion(table, row, parts), row.at);
    }
    if (rows.length < ROWS_AT_ONCE) return;
    at = rows.at(-1)!.at;
  }
}
