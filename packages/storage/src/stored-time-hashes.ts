import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataTable } from "@work-intelligence/core";
import { AgentReviewService, OPEN_STATUS_LIST } from "./agent-review-service.js";
import { KnowledgePageList } from "./knowledge-page-list.js";
import { KnowledgeService } from "./knowledge-service.js";
import { openSnapshotFingerprints } from "./outstanding-cleanup-service.js";
import { OPEN_CLEANUP_REQUEST, OPEN_CLEANUP_SNAPSHOTS } from "./outstanding-cleanup-requests.js";
import { ProjectRepository } from "./project-repository.js";
import type { StoredTimeHashCarrier } from "./schema-migrations.js";

/*
 * Two hashes are stored over the text of stored times and kept by this module: a cleanup snapshot row's
 * `source_fingerprint` and an Agent review item's `fingerprint` (the item turns stale once either differs). Respelling a source time keeps its instant, so a hash that was current
 * before the respelling is set to the value its sources give after it, in the same transaction (B32 round 3, item 8).
 * A hash that was already out of date stays as it was. Only the upgrade needs this: an import carries no open request
 * (`dropOpenRequests`), and both hashes belong to one.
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
 * The current-hash readers, built read-only over `db` and fresh each time, so no cached result outlives the rewrite.
 * What a hash read uses is given for real (a Knowledge record's staleness reads its project's name and root); what only a
 * write or a search needs throws, and that error ends the upgrade (B32 round 6: a catch-all had hidden that the Knowledge
 * kind's revisions read `getProjectById`, so they were never carried).
 */
function readers(db: DatabaseSync) {
  const unavailable = (): never => {
    throw new Error("Not available while the stored times are respelled.");
  };
  const projects = new ProjectRepository(db);
  const knowledge = new KnowledgeService(db, {
    checkProjectRoot: unavailable,
    checkProjectById: unavailable,
    getProjectById: (projectId) => projects.getById(projectId),
    searchKnowledge: unavailable,
    searchKnowledgeByCursor: unavailable,
  });
  const reviews = new AgentReviewService(db, {
    checkProjectRoot: unavailable,
    checkProjectById: unavailable,
    recordKnowledge: unavailable,
    updateKnowledge: unavailable,
    pages: new KnowledgePageList(db, true),
    withKnowledgeTrustMany: (items) => knowledge.withKnowledgeTrustMany(items),
    knowledgeInDoubt: (projectId) => knowledge.inDoubt(projectId),
    laterSessionsOf: unavailable,
    withdrawConfirmation: unavailable,
  });
  return { knowledge, reviews };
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
      .get(JSON.stringify(OPEN_STATUS_LIST)) !== undefined,
  read: (db) => readers(db).reviews.openItemFingerprints(),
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
