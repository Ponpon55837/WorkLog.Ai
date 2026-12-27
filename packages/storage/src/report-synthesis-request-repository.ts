import type { DatabaseSync } from "node:sqlite";
import { runReadUpkeep } from "./read-upkeep.js";
import { runImmediateTransaction } from "./sqlite-transaction.js";
import { throughIndex } from "./database-schema.js";

const REPORT_SYNTHESIS_PROCESSING_TIMEOUT_MS = 30 * 60 * 1000;

export class ReportSynthesisRequestRepository {
  public constructor(private readonly db: DatabaseSync) {}

  /** Takes the write lock only when a request is stale; in a caller's transaction it is part of that one. */
  public recoverStale(now = Date.now()): void {
    runReadUpkeep(() => this.recover(now));
  }

  private recover(now: number): void {
    const cutoff = now - REPORT_SYNTHESIS_PROCESSING_TIMEOUT_MS;
    const rows = this.db
      .prepare(
        // Seeks the processing requests by status: the list index leads with the project (migration 65).
        `SELECT r.id, r.started_at
         FROM ${throughIndex("idx_report_synthesis_requests_status", "r")}
         WHERE r.status = 'processing' AND r.started_at IS NOT NULL`,
      )
      .all() as Array<{ id: string; started_at: string | null }>;
    const staleRows = rows.filter((row) => {
      const startedAt = row.started_at ? Date.parse(row.started_at) : Number.NaN;
      return Number.isFinite(startedAt) && startedAt <= cutoff;
    });

    if (staleRows.length === 0) {
      return;
    }

    const failureReason = "報告提煉超過 30 分鐘仍未完成，已標記為可重試；原始報告與既有摘要未受影響。";
    runImmediateTransaction(this.db, () => {
      const update = this.db.prepare(
        `UPDATE report_synthesis_requests
         SET status = 'failed', failure_reason = ?, completed_at = NULL
         WHERE id = ? AND status = 'processing' AND started_at = ?`,
      );
      for (const row of staleRows) {
        update.run(failureReason, row.id, row.started_at);
      }
    });
  }
}
