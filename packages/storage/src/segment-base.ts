import type { DatabaseSync } from "node:sqlite";
import type { BaselineEvent } from "./baseline-reattribution.js";
import { isCommitSha } from "./session-record-codecs.js";

export type SegmentBase = {
  headCommit: string;
  observedAt: string;
  /** The checkout label the start was observed in, and the identity of that checkout in this database. */
  ref?: string;
  local?: string;
};

export const SEGMENT_BASE_FIELD = "segmentBase";

export function readSegmentBase(db: DatabaseSync, sessionId: string): SegmentBase | undefined {
  const row = db
    .prepare(
      `SELECT details_json FROM work_events
       WHERE session_id = ? AND json_valid(details_json) AND json_extract(details_json, '$.field') = ?
       ORDER BY occurred_at ASC LIMIT 1`,
    )
    .get(sessionId, SEGMENT_BASE_FIELD) as { details_json: string } | undefined;
  if (!row) return undefined;
  try {
    const { headCommit, observedAt, ref, local } = JSON.parse(row.details_json) as Record<string, unknown>;
    return typeof headCommit === "string" && isCommitSha(headCommit) && typeof observedAt === "string"
      ? {
          headCommit: headCommit.toLowerCase(),
          observedAt,
          ...(typeof ref === "string" ? { ref } : {}),
          ...(typeof local === "string" ? { local } : {}),
        }
      : undefined;
  } catch {
    return undefined;
  }
}

export function deleteSegmentBase(db: DatabaseSync, sessionId: string): void {
  db.prepare(
    `DELETE FROM work_events
     WHERE session_id = ? AND json_valid(details_json) AND json_extract(details_json, '$.field') = ?`,
  ).run(sessionId, SEGMENT_BASE_FIELD);
}

export function segmentBaseNote(base: SegmentBase): BaselineEvent {
  return {
    type: "note",
    summary: "已記錄開工記錄領取的 Git 起點（head commit），完成時用於判斷變更檔案；完成時移除。",
    details: {
      field: SEGMENT_BASE_FIELD,
      source: "server_observed_git",
      headCommit: base.headCommit,
      observedAt: base.observedAt,
      ...(base.ref === undefined ? {} : { ref: base.ref }),
      ...(base.local === undefined ? {} : { local: base.local }),
    },
    occurredAt: base.observedAt,
  };
}
