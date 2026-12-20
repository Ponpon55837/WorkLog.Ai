import type { DatabaseSync } from "node:sqlite";
import type { BaselineEvent } from "./baseline-reattribution.js";
import { isCommitSha } from "./session-record-codecs.js";

/** Where the work began, as the server observed it: the checkout label, and what its HEAD showed then. */
export type StartSource = {
  ref: string;
  headCommit?: string;
  branch?: string;
  observedAt: string;
};

export const START_SOURCE_FIELD = "startSource";

export function readStartSource(db: DatabaseSync, sessionId: string): StartSource | undefined {
  const row = db
    .prepare(
      `SELECT details_json FROM work_events
       WHERE session_id = ? AND json_valid(details_json) AND json_extract(details_json, '$.field') = ?
       ORDER BY occurred_at ASC LIMIT 1`,
    )
    .get(sessionId, START_SOURCE_FIELD) as { details_json: string } | undefined;
  if (!row) return undefined;
  try {
    const { ref, headCommit, branch, observedAt } = JSON.parse(row.details_json) as Record<string, unknown>;
    if (typeof ref !== "string" || typeof observedAt !== "string") return undefined;
    return {
      ref,
      observedAt,
      ...(typeof headCommit === "string" && isCommitSha(headCommit) ? { headCommit: headCommit.toLowerCase() } : {}),
      ...(typeof branch === "string" ? { branch } : {}),
    };
  } catch {
    return undefined;
  }
}

export function startSourceNote(source: StartSource): BaselineEvent {
  return {
    type: "note",
    summary: "已記錄開工時伺服器觀察到的 checkout 與 Git 起點；完成時保留。",
    details: {
      field: START_SOURCE_FIELD,
      ref: source.ref,
      ...(source.headCommit === undefined ? {} : { headCommit: source.headCommit }),
      ...(source.branch === undefined ? {} : { branch: source.branch }),
      observedAt: source.observedAt,
    },
    occurredAt: source.observedAt,
  };
}
