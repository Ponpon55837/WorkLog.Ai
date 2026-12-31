import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RANKED_TABLES } from "../helpers/version-rank.js";
import { pathsUnder } from "../helpers/listed-files.js";

/**
 * Every statement in storage that can change a stored row of an exported table is accounted for here, in source
 * order: either by the property-table steps (version-rank-writes) that run it, or by why the invariant does not
 * reach it. A new statement, or one moved to another table or first column, fails until it is classified.
 */
const STORAGE = fileURLToPath(new URL("../../packages/storage/src/", import.meta.url));
const PROPERTY_TABLE = readFileSync(fileURLToPath(new URL("./version-rank-writes.test.ts", import.meta.url)), "utf8");

type Classification =
  /** The statement moves the row's version forward from the row's own (`advancedAtSql`). */
  | { advances: string[] }
  /** The write's version is this server's clock: only a skewed clock or the same millisecond can break it (accepted). */
  | { now: string[] }
  | { exempt: string };

const advances = (...steps: string[]): Classification => ({ advances: steps });
const now = (...steps: string[]): Classification => ({ now: steps });
const exempt = (why: string): Classification => ({ exempt: why });
const times = (count: number, classification: Classification) => Array<Classification>(count).fill(classification);

const UPGRADE = exempt("schema upgrade: runs once, before any copy of this schema can be exported");
const IMPORT = exempt("import: the row takes the imported or merged version, not a new one");
const MASKING = exempt("redaction and stored-time repair rewrite values in place, deliberately without a new version");
const DELETION = exempt("permanent deletion clearing references to what was deleted");
const STALE = exempt("stale timeout: recovered alike on every machine, so it must not carry this machine's time");
const LOCAL = exempt("only this machine's own columns, which no export compares");
const MARK = exempt("a person's mark: an import goes by who answered for it on each computer, which no version says");
const SHOWN = exempt("what is shown over an item's own status follows from the rows of the chain and is no version");
const TEXT_MARKS = exempt("which words are an Agent's, of this computer alone: no export has the cell");
const COUNTED = exempt("the triggers' own count of the changes made here (`row-versions.ts`)");
const ITEM_PLACE = exempt("a listed item's place and words follow its Session's version (ORDERED_ELSEWHERE)");
const DECISION_PLACE = exempt("a decision's words and place follow its Session's version (ORDERED_ELSEWHERE)");
const CURSOR = exempt("review cursor: an import keeps the further Session, whatever the versions say");

const LEDGER: Record<string, Classification[]> = {
  "agent-review-service.ts agent_review_requests status": [
    now("read review context"),
    now("cancel review"),
    now("submit verdicts"),
  ],
  "agent-review-service.ts agent_review_request_items overturned_at": [
    advances("overturn decision", "overturn candidate", "overturn Knowledge"),
  ],
  "agent-review-service.ts agent_review_request_items submission_id": [now("submit verdicts")],
  "agent-review-service.ts session_decisions review_status": [advances("overturn decision"), now("submit verdicts")],
  "agent-review-service.ts knowledge_candidates status": [advances("overturn candidate"), now("submit verdicts")],
  "database-redaction.ts ${read.table} $": [MASKING],
  "database-redaction.ts ${table} $": [MASKING],
  "database-redaction.ts sessions redaction_count": [LOCAL],
  // The part a silent write adds, then what a write says.
  "decision-left.ts session_decisions left_json": times(2, DECISION_PLACE),
  "deletion-record.ts ${table} $": [exempt("the citation the row had before its target was deleted: the same value")],
  "diagram-service.ts session_diagrams voided_at": [advances("void diagram", "restore diagram")],
  "knowledge-candidates.ts knowledge_candidate_requests status": [
    now("read candidate context"),
    now("submit candidates"),
    now("cancel candidate request"),
  ],
  "knowledge-candidates.ts knowledge_candidates status": [now("reject candidate"), now("accept candidate")],
  "knowledge-page-service.ts knowledge_pages title": [
    now("request page again"),
    now("save page", "save page again", "edit page"),
  ],
  "knowledge-page-service.ts knowledge_pages sections_json": [now("save page section")],
  "knowledge-page-import.ts knowledge_pages covered_through_completed_at": [IMPORT],
  "knowledge-page-import.ts knowledge_pages reviewed_through_revision": [IMPORT],
  "knowledge-page-progress.ts knowledge_pages review_basis_json": [DELETION],
  "knowledge-page-import.ts knowledge_pages source_marks_json": [LOCAL],
  "knowledge-page-source-landing.ts knowledge_pages source_marks_json": [LOCAL],
  "knowledge-page-source-marks.ts knowledge_pages source_marks_json": [DELETION],
  "knowledge-page-service.ts knowledge_pages covered_through_completed_at": [CURSOR],
  "knowledge-service.ts knowledge status": [advances("supersede"), SHOWN, SHOWN],
  "knowledge-service.ts knowledge status_overridden": [SHOWN],
  "knowledge-service.ts knowledge kind": [advances("edit", "archive", "restore", "confirm")],
  "knowledge-service.ts knowledge convention_confirmed_at": [MARK],
  "project-data-transfer.ts knowledge convention_confirmed_at": [MARK],
  "metadata-backfill-service.ts metadata_backfill_requests status": [
    advances("cancel backfill"),
    now("read backfill"),
    now("read backfill", "apply backfill"),
  ],
  "outstanding-cleanup-service.ts outstanding_items status": [advances("submit cleanup")],
  "outstanding-cleanup-service.ts outstanding_cleanup_requests status": [now("cancel cleanup"), now("submit cleanup")],
  // The rows that change move out of the way first, then take their place; the statements are listed per table.
  "outstanding-item-membership.ts outstanding_items position": times(2, ITEM_PLACE),
  "outstanding-item-membership.ts session_decisions position": [DECISION_PLACE, IMPORT],
  "outstanding-item-service.ts outstanding_items status": [advances("status", "batch", "finalize in place", "resolve")],
  "project-data-transfer.ts knowledge_pages version": [IMPORT],
  // Who decided follows the list that stays, and that is its Session's version.
  "project-data-decision-sets.ts session_decisions origin": [DECISION_PLACE],
  "project-data-item-sets.ts outstanding_items updated_at": [IMPORT],
  "project-data-transfer.ts ${table} $": [IMPORT],
  "request-merge.ts ${table} $": [IMPORT],
  // Moved with a write of a text, and dropped once words of the Session are hidden.
  "replaced-text.ts sessions request_fingerprint": times(2, TEXT_MARKS),
  "report-synthesis-service.ts report_synthesis_requests status": [
    advances("cancel report"),
    advances("retry report"),
    now("read report"),
    now("save report"),
  ],
  "stalled-requests.ts ${table} started_at": [
    exempt("when the Agent last acted on a request in process: no import takes such a request"),
  ],
  "stalled-requests.ts ${table} status": [STALE],
  "schema-migrations.ts ${table} walk_seq": [UPGRADE],
  "schema-migrations.ts session_links changed_at": [UPGRADE],
  // The second is the insert trigger's: every stamp of a new row, its first count included.
  "schema-migrations.ts ${table} $": [UPGRADE, COUNTED],
  "schema-migrations.ts ${table} vv": [COUNTED],
  "row-versions.ts ${table} vv": [MASKING],
  "finalize-drawings.ts sessions vv": [advances("replace diagrams")],
  "first-versions.ts ${table} vv": [UPGRADE],
  "project-data-transfer.ts ${table} vv": [IMPORT],
  "schema-migrations.ts sessions change_seq": [UPGRADE],
  "schema-migrations.ts sessions first_idempotency_key": [LOCAL],
  "schema-migrations.ts sessions started_at": [UPGRADE],
  "schema-migrations.ts sessions updated_at": [UPGRADE],
  "schema-migrations.ts sessions changed_files_confirmed": [UPGRADE],
  "schema-migrations.ts sessions content_updated_at": times(2, UPGRADE),
  "schema-migrations.ts outstanding_cleanup_proposals review_status": [UPGRADE],
  "schema-migrations.ts outstanding_cleanup_proposals evidence_count": [UPGRADE],
  // Two of the three are migration 74: completion from the items, and no items left.
  "schema-migrations.ts outstanding_cleanup_requests status": times(3, UPGRADE),
  "schema-migrations.ts agent_review_requests status": times(2, UPGRADE),
  "schema-migrations.ts knowledge_candidate_requests status": times(2, UPGRADE),
  "schema-migrations.ts metadata_backfill_requests status": [UPGRADE],
  "schema-migrations.ts report_synthesis_requests status": [UPGRADE],
  "schema-migrations.ts evidence state_changed_at": [UPGRADE],
  "schema-migrations.ts session_diagrams state_changed_at": [UPGRADE],
  // Migration 75 gives back the time an overturn emptied, for decisions and candidates.
  "schema-migrations.ts session_decisions reviewed_at": [UPGRADE],
  "schema-migrations.ts knowledge_candidates decided_at": times(2, UPGRADE),
  "schema-migrations.ts outstanding_items position": [UPGRADE],
  "schema-migrations.ts report_synthesis_requests time_zone": times(2, UPGRADE),
  "project-data-transfer.ts sessions receipt_revision": [LOCAL],
  "projector/projector.ts ${table} $": [exempt("a projection's own tables: derived from the facts and never exported")],
  "schema-migrations.ts agent_review_request_items decision_sequence": [UPGRADE],
  "schema-migrations.ts knowledge convention_confirmed_at": [UPGRADE],
  "schema-migrations.ts knowledge last_confirmed_at": [UPGRADE],
  "schema-migrations.ts knowledge session_id": [UPGRADE],
  "schema-migrations.ts knowledge_pages checked_through_session_id": [UPGRADE],
  "schema-migrations.ts knowledge_pages covered_through_completed_at": times(2, UPGRADE),
  // The one statement that moves a stored Session's version, for every write below that changes its content.
  "session-content-time.ts sessions content_updated_at": [
    advances("title", "summary", "reword", "verification", "metadata", "void Session", "finalize in place"),
  ],
  "session-decision-service.ts session_decisions position": times(2, DECISION_PLACE),
  "session-decision-service.ts session_decisions text": [DECISION_PLACE],
  "session-decision-service.ts session_decisions review_status": [now("review decision")],
  "session-deletion-service.ts knowledge session_id": [DELETION],
  "session-deletion-service.ts knowledge_candidates session_id": [DELETION],
  "session-deletion-service.ts knowledge_pages checked_through_session_id": [DELETION],
  "session-record-service.ts sessions verification_json": [advances("verification")],
  // The one write of every entry, an import's too, which keeps the version the merge chose.
  "session-link-merge.ts session_links id": [advances("link", "unlink", "relink")],
  // Only `updated_at`: no version of the Session, which the writes beside it leave as it is.
  "session-record-service.ts sessions updated_at": [now("link", "void diagram", "void evidence")],
  "session-record-service.ts sessions changed_files_json": [advances("metadata")],
  "session-record-service.ts sessions commit_sha": [advances("git metadata")],
  "session-record-service.ts sessions receipt_revision": times(4, LOCAL),
  "session-record-service.ts sessions completed_at": [advances("git metadata")],
  "session-record-service.ts sessions started_at": [advances("git metadata")],
  "session-record-service.ts sessions summary": [advances("summary")],
  "session-record-service.ts sessions title": [advances("title")],
  "session-record-service.ts sessions work_summary_json": [advances("reword")],
  "session-record-service.ts sessions voided_at": [advances("void Session", "restore Session")],
  "session-record-service.ts evidence summary": [advances("correct evidence")],
  "session-record-service.ts evidence voided_at": [advances("void evidence", "restore evidence")],
  "session-record-service.ts sessions redaction_count": times(2, LOCAL),
  "store.ts sessions receipt_revision": [LOCAL],
  "store.ts sessions redaction_count": [LOCAL],
  "store.ts sessions request_fingerprint": [LOCAL],
  "store.ts sessions title": [advances("finalize in place")],
  "stored-time-hashes.ts agent_review_request_items fingerprint": [MASKING],
  "stored-times.ts ${quoteIdentifier(copy.table)} $": [MASKING],
  "stored-times.ts ${target} $": [MASKING],
  "stored-times.ts ${quoteIdentifier(table)} $": [MASKING],
};

/** `receiptRevisionAssignment` writes this column inside a statement keyed by another first column: each call counts. */
const SHARED_RECEIPT_REVISION = /(?<!function )\breceiptRevisionAssignment\(/g;

/** `UPDATE t SET column` and the upsert form, over line breaks; `t` may be a template hole, and `$` stands for a column that is one. */
const STATEMENT =
  /\bUPDATE\s+(?:OR\s+\w+\s+)?(\$\{[^}]+\}|\w+)\s+SET\s+(\$|\w+)|\bINSERT\s+INTO\s+(\w+)[^`]*?\bDO\s+UPDATE\s+SET\s+(\w+)/g;

function statements(): Record<string, number> {
  const found: Record<string, number> = {};
  const files = pathsUnder(STORAGE).filter((file) => file.endsWith(".ts"));
  for (const file of files) {
    for (const match of readFileSync(join(STORAGE, file), "utf8").matchAll(STATEMENT)) {
      const table = match[1] ?? match[3]!;
      if (!table.startsWith("$") && !(RANKED_TABLES as string[]).includes(table)) continue;
      const key = `${file} ${table} ${match[2] ?? match[4]!}`;
      found[key] = (found[key] ?? 0) + 1;
    }
    for (const _call of readFileSync(join(STORAGE, file), "utf8").matchAll(SHARED_RECEIPT_REVISION)) {
      const key = `${file} sessions receipt_revision`;
      found[key] = (found[key] ?? 0) + 1;
    }
  }
  return found;
}

describe("every statement that changes an exported row", () => {
  it("is in the ledger", () => {
    expect(statements()).toEqual(
      Object.fromEntries(Object.entries(LEDGER).map(([key, classifications]) => [key, classifications.length])),
    );
  });

  // The ledger names the first column a statement sets; this one also sees the column behind another. Written directly, it
  // moves the version of a Session whose content did not change, or passes a last touch off as the time of the content.
  it("sets a stored Session's content time in one place, and in the upgrades", () => {
    const setters = pathsUnder(STORAGE)
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) =>
        Array<string>(
          readFileSync(join(STORAGE, file), "utf8").match(/(?<!")\bcontent_updated_at\s*=(?!=)/g)?.length ?? 0,
        ).fill(file),
      );
    expect(setters).toEqual(["schema-migrations.ts", "schema-migrations.ts", "session-content-time.ts"]);
  });

  it("names property-table steps that exist", () => {
    const named = Object.values(LEDGER)
      .flat()
      .flatMap((entry) => ("exempt" in entry ? [] : "now" in entry ? entry.now : entry.advances));
    expect([...new Set(named)].filter((step) => !PROPERTY_TABLE.includes(`"${step}"`))).toEqual([]);
  });
});
