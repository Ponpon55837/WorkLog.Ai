import type { DatabaseSync } from "node:sqlite";
import { deleteServerFact, readServerFact, serverFact, type ServerFact } from "./server-facts.js";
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
  const details = readServerFact(db, sessionId, SEGMENT_BASE_FIELD);
  if (!details) return undefined;
  const { headCommit, observedAt, ref, local } = details;
  return typeof headCommit === "string" && isCommitSha(headCommit) && typeof observedAt === "string"
    ? {
        headCommit: headCommit.toLowerCase(),
        observedAt,
        ...(typeof ref === "string" ? { ref } : {}),
        ...(typeof local === "string" ? { local } : {}),
      }
    : undefined;
}

export function deleteSegmentBase(db: DatabaseSync, sessionId: string): void {
  deleteServerFact(db, sessionId, SEGMENT_BASE_FIELD);
}

export function segmentBaseNote(base: SegmentBase): ServerFact {
  return serverFact({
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
  });
}
