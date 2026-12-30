import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataTable } from "@work-intelligence/core";
import { AgentReviewService } from "./agent-review-service.js";
import { openSnapshotFingerprints } from "./outstanding-cleanup-service.js";
import { OPEN_CLEANUP_REQUEST, OPEN_CLEANUP_SNAPSHOTS } from "./outstanding-cleanup-requests.js";
import { OPEN_STATUSES } from "./request-statuses.js";
import type { StoredTimeHashCarrier } from "./schema-migrations.js";

/*
 * Two hashes are stored over the text of stored times and kept by this module: a cleanup snapshot row's
 * `source_fingerprint` and an Agent review item's `fingerprint` (the item turns stale once either differs). Respelling a source time keeps its instant, so a hash that was current
 * before the respelling is set to the value its sources give after it, in the same transaction (B32 round 3, item 8).
 * A hash that was already out of date stays as it was. Only the upgrade needs this: both hashes are read of a
 * request workable here alone, and no import makes one of those (`projectFileRequests`).
 */

type Hashes = Map<string, { stored: string; current: string }>;

interface HashHolder {
  readonly table: ProjectDataTable;
  /** Whether any stored row could be carried: one indexed probe, so an empty holder costs no read of its sources. */
  holds(db: DatabaseSync): boolean;
  /** Each stored row whose source is still there, by key: the hash it stored and the one its sources give now. */
  read(db: DatabaseSync): Hashes;
  write(db: DatabaseSync, key: string, value: string): void;
}

/**
 * The current-hash reader, built read-only over `db` and fresh each time, so no cached result outlives the rewrite. What
 * only a write or a search needs throws, and that error ends the upgrade. The path projection is not there yet, so a
 * Knowledge record is read without what later work says of it: an item placed for that turns stale, one placed for a
 * contradiction is carried.
 */
function reviewReader(db: DatabaseSync): AgentReviewService {
  const unavailable = (): never => {
    throw new Error("Not available while the stored times are respelled.");
  };
  return new AgentReviewService(db, {
    checkProjectRoot: unavailable,
    checkProjectById: unavailable,
    recordKnowledge: unavailable,
    updateKnowledge: unavailable,
    pages: { catchUp: unavailable, ofReview: unavailable, waitingOf: unavailable },
    withKnowledgeTrustMany: (items) => items,
    trustedOnceCommitted: unavailable,
    catchUpStaleness: unavailable,
    doubt: { inDoubt: unavailable, readDoubt: unavailable },
    laterSessionsOf: () => new Map(),
    withdrawConfirmation: unavailable,
    putBackConvention: unavailable,
  });
}

const CLEANUP_SNAPSHOTS: HashHolder = {
  table: "outstanding_cleanup_request_items",
  holds: (db) =>
    db.prepare(`SELECT 1 FROM ${OPEN_CLEANUP_SNAPSHOTS} WHERE ${OPEN_CLEANUP_REQUEST} LIMIT 1`).get() !== undefined,
  read: openSnapshotFingerprints,
  write(db, key, value) {
    db.prepare("UPDATE outstanding_cleanup_request_items SET source_fingerprint = ? WHERE id = ?").run(value, key);
  },
};

const AGENT_REVIEW_ITEMS: HashHolder = {
  table: "agent_review_request_items",
  holds: (db) =>
    db
      .prepare("SELECT 1 FROM agent_review_requests WHERE status IN (SELECT value FROM json_each(?)) LIMIT 1")
      .get(JSON.stringify(OPEN_STATUSES.agent_review_requests)) !== undefined,
  read: (db) => reviewReader(db).openItemFingerprints(),
  write(db, key, value) {
    db.prepare("UPDATE agent_review_request_items SET fingerprint = ? WHERE id = ?").run(value, key);
  },
};

const HOLDERS = [CLEANUP_SNAPSHOTS, AGENT_REVIEW_ITEMS] as const;

type CurrentTimeHashes = ReadonlyArray<ReadonlySet<string>>;

/**
 * The keys whose stored hash is current; a holder that holds nothing is not read. No error is stepped past, a missing
 * table or column included: these reads run in the upgrade's write transaction, where an error such as
 * SQLITE_FULL has already rolled the transaction back (B32 round 6, S-g), and a column missing from the schema the read
 * runs on means its SQL was written for another schema, which must stop the upgrade rather than leave hidden items to
 * come back (B32 round 7, M-1).
 */
function currentKeys(db: DatabaseSync, holder: HashHolder): Set<string> {
  if (!holder.holds(db)) return new Set();
  return new Set([...holder.read(db)].filter(([, hash]) => hash.stored === hash.current).map(([key]) => key));
}

/** The carrier the upgrading entries pass to the migrations (`SchemaMigrationContext.timeHashes`). */
export const STORED_TIME_HASHES: StoredTimeHashCarrier = {
  current: (db): CurrentTimeHashes => HOLDERS.map((holder) => currentKeys(db, holder)),
  carry(db, current) {
    HOLDERS.forEach((holder, index) => {
      const keys = (current as CurrentTimeHashes)[index]!;
      if (keys.size === 0) return;
      for (const [key, hash] of holder.read(db)) {
        if (keys.has(key) && hash.stored !== hash.current) holder.write(db, key, hash.current);
      }
    });
  },
};
