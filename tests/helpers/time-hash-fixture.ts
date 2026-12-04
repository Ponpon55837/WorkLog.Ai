import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

/*
 * Files the released 1.7.28 build wrote (tests/fixtures/time-hashes/generate.mjs): a schema-46 database whose stored
 * hashes 1.7 computed over times it stored with an offset (four Attention items hidden or snoozed, an open cleanup
 * request and an open Agent review), and that database's project export. Each path of B32's item 8 must keep them
 * current: the times are respelled, not changed.
 */
const FIXTURE = join(import.meta.dirname, "..", "fixtures", "time-hashes");

export interface TimeHashFacts {
  readonly hiddenKinds: readonly string[];
  readonly cleanupRequestId: string;
  readonly reviewRequestId: string;
}

export const TIME_HASH_FACTS = JSON.parse(readFileSync(join(FIXTURE, "facts.json"), "utf8")) as TimeHashFacts;

/** A fresh copy of the 1.7.28 database, in its own temporary folder. */
export function copyOf17Database(): { directory: string; databasePath: string } {
  const directory = mkdtempSync(join(tmpdir(), "wi-time-hashes-"));
  const databasePath = join(directory, "work.sqlite");
  copyFileSync(join(FIXTURE, "schema-46.sqlite"), databasePath);
  return { directory, databasePath };
}

/** The 1.7.28 project export, parsed afresh. */
export function export17(): unknown {
  return JSON.parse(readFileSync(join(FIXTURE, "export.json"), "utf8"));
}

/** What the stored hashes decide, as the user sees it. */
export function hashOutcomes(store: WorkIntelligenceStore) {
  const attention = store.getAttention();
  const cleanup = store.getOutstandingCleanupContext({ requestId: TIME_HASH_FACTS.cleanupRequestId });
  const review = store.getAgentReviewContext({ requestId: TIME_HASH_FACTS.reviewRequestId });
  return {
    visibleKinds: "items" in attention ? attention.items.map((item) => item.kind).sort() : attention.outcome,
    cleanupStale: "items" in cleanup ? cleanup.items.map((item) => item.stale) : cleanup.outcome,
    reviewStates:
      "items" in review
        ? review.items.filter((item) => item.itemKind === "knowledge").map((item) => item.state)
        : review.outcome,
  };
}
