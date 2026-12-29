import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow, VersionedTable } from "@work-intelligence/core";
import { drawnByPlace, finalizeDrawings } from "./finalize-drawings.js";
import { linkPairKey, linkRowOf } from "./session-link-merge.js";

interface CountedContent {
  /** What the row says. */
  says: readonly string[];
  /** States kept as a time: only whether there is one. */
  states?: readonly string[];
  /** The latest of these is when the row last changed: content said again later is another version. */
  times?: readonly string[];
}

/**
 * What the first count of a row is made from. Frozen: a code already given is never given anew, so a column added to
 * these tables later does not belong here, and a value that a later version respells only makes an order unknown.
 *
 * Left out are what differs between two computers that hold one row (the project, the address of an imported Session),
 * what a deletion empties, places in lists and derived values.
 */
const COUNTED_CONTENT: Readonly<Record<VersionedTable, CountedContent>> = {
  // No time: its times also move for its links and its evidence. The drawings it was finalized with are added to it.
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
  // With its time: voided and restored it says again what it said.
  evidence: {
    says: ["kind", "reference", "summary", "void_reason"],
    states: ["voided_at"],
    times: ["captured_at", "voided_at", "state_changed_at"],
  },
  // With its time: removed and linked again it says again what it said.
  session_links: {
    says: ["session_id", "related_session_id", "relation", "source"],
    states: ["removed_at", "changed_at"],
    times: ["created_at", "removed_at", "changed_at"],
  },
  // With its time: only a change of what it says moves it.
  knowledge: {
    says: ["kind", "title", "body", "tags_json", "references_json", "status", "applies_to_json"],
    times: ["created_at", "updated_at"],
  },
  // With its time: a review taken back and given again says again what it said.
  session_decisions: {
    says: ["knowledge_id", "origin", "review_status", "reviewed_by", "review_reason"],
    states: ["reviewed_at"],
    times: ["reviewed_at"],
  },
  // No time: its times also move for its versions.
  knowledge_pages: { says: ["title", "question"] },
  // With its time: voided and restored it says again what it said.
  session_diagrams: {
    says: ["title", "kind", "format_version", "source", "void_reason"],
    states: ["voided_at"],
    times: ["created_at", "voided_at", "state_changed_at"],
  },
  // With its time: a decision taken back and given again says again what it said.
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
    times: ["created_at", "decided_at"],
  },
  // With its time: opened again it says again what it said.
  outstanding_items: { says: ["status"], times: ["created_at", "updated_at"] },
};

/** What a Session with no drawing was finalized with. */
const NO_DRAWINGS = drawnByPlace("", []);
/** The one list whose order says nothing. */
const UNORDERED = "changed_files_provenance_json";
const ROWS_AT_ONCE = 500;
const DRAWN_SQL = "EXISTS (SELECT 1 FROM session_diagrams d WHERE d.session_id = sessions.id)";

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
 * computer's. Two copies that say the same are one version on every computer; two that do not share no code, so nothing
 * says which came first. The row's ID keeps a short text from being looked up by its code; a link has the pair instead,
 * as two computers that link one pair give it two IDs. `drawn` is what a Session was finalized with (`drawnByPlace`).
 */
export function firstVersion(table: VersionedTable, row: ProjectDataRow, drawn = NO_DRAWINGS): string {
  const { says, states = [], times = [] } = COUNTED_CONTENT[table];
  const content = [
    ...says.map((column) => said(row, column)),
    ...states.map((column) => String(Boolean(row[column]))),
    ...(table === "sessions" ? [drawn] : []),
    String(times.reduce((latest, column) => Math.max(latest, Date.parse(String(row[column])) || 0), 0)),
  ];
  const identity = table === "session_links" ? linkPairKey(linkRowOf(row)) : row.id;
  const digest = createHash("sha256").update(JSON.stringify([table, identity, ...content]));
  return JSON.stringify({ [`~${digest.digest().subarray(0, 8).toString("base64url")}`]: 1 });
}

/** Gives every stored row its first count, a few at a time. The caller has taken the table's triggers away. */
export function writeFirstVersions(db: DatabaseSync, table: VersionedTable): void {
  const { says, states = [], times = [] } = COUNTED_CONTENT[table];
  const columns = [...new Set(["id", ...says, ...states, ...times])].join(", ");
  const drawn = table === "sessions" ? DRAWN_SQL : "0";
  const read = db.prepare(
    `SELECT rowid AS at, ${drawn} AS drawn, ${columns} FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`,
  );
  const write = db.prepare(`UPDATE ${table} SET vv = ? WHERE rowid = ?`);
  let at = Number.MIN_SAFE_INTEGER;
  for (;;) {
    const rows = read.all(at, ROWS_AT_ONCE) as Array<ProjectDataRow & { at: number; drawn: number }>;
    for (const row of rows) {
      write.run(firstVersion(table, row, row.drawn ? finalizeDrawings(db, String(row.id)) : undefined), row.at);
    }
    if (rows.length < ROWS_AT_ONCE) return;
    at = rows.at(-1)!.at;
  }
}
