import type { DatabaseSync } from "node:sqlite";
import type { AttentionKind } from "@work-intelligence/core";
import { AgentReviewService } from "./agent-review-service.js";
import { AttentionService } from "./attention-service.js";
import { KnowledgePageService } from "./knowledge-page-service.js";
import { KnowledgeService } from "./knowledge-service.js";
import { openSnapshotFingerprints } from "./outstanding-cleanup-service.js";
import type { StoredTimeHashCarrier } from "./schema-migrations.js";

/*
 * Three hashes are stored over the text of stored times: an Attention preference's `source_revision` (it applies while
 * equal to its item's revision), a cleanup snapshot row's `source_fingerprint` and an Agent review item's `fingerprint`
 * (the item turns stale once either differs). Respelling a source time keeps its instant, so a hash that was current
 * before the respelling is set to the value its sources give after it, in the same transaction (B32 round 3, item 8).
 * A hash that was already out of date stays as it was.
 */

type Hashes = Map<string, { stored: string; current: string }>;

interface HashHolder {
  /** Each stored row whose source is still there, by key: the hash it stored and the one its sources give now. */
  read(db: DatabaseSync): Hashes;
  write(db: DatabaseSync, key: string, value: string): void;
}

/** The current-hash readers, built read-only over `db` and fresh each time, so no cached result outlives the rewrite. */
function readers(db: DatabaseSync) {
  const unavailable = (): never => {
    throw new Error("Not available while the stored times are respelled.");
  };
  const knowledge = new KnowledgeService(db, {
    checkProjectRoot: unavailable,
    getProjectById: unavailable,
    searchKnowledge: unavailable,
  });
  const pages = new KnowledgePageService(db, { checkProjectRoot: unavailable, checkProjectById: unavailable });
  const attention = new AttentionService(db, {
    checkProjectById: unavailable,
    refreshRequests: () => undefined,
    knowledgeInDoubt: (projectId) => knowledge.inDoubt(projectId),
    knowledgeInDoubtOf: (projectId, id) => knowledge.inDoubtOf(projectId, id),
    pages: (projectId) => pages.attentionPages(projectId),
  });
  const reviews = new AgentReviewService(db, {
    checkProjectRoot: unavailable,
    checkProjectById: unavailable,
    recordKnowledge: unavailable,
    updateKnowledge: unavailable,
    pagesCitingSessions: unavailable,
    pendingPages: unavailable,
    withKnowledgeTrustMany: (items) => knowledge.withKnowledgeTrustMany(items),
    knowledgeInDoubt: (projectId) => knowledge.inDoubt(projectId),
    laterSessionsOf: unavailable,
    withdrawConfirmation: unavailable,
  });
  return { attention, reviews };
}

const ATTENTION_PREFERENCES: HashHolder = {
  read(db) {
    const preferences = db
      .prepare(
        `SELECT a.id, a.kind, a.project_id, a.source_id, a.source_revision FROM attention_preferences a
         JOIN projects p ON p.id = a.project_id AND p.status = 'tracked'`,
      )
      .all() as Array<{
      id: string;
      kind: AttentionKind;
      project_id: string;
      source_id: string;
      source_revision: string;
    }>;
    const hashes: Hashes = new Map();
    if (preferences.length === 0) return hashes;
    const { attention } = readers(db);
    const revisions = new Map<string, Map<string, string>>();
    for (const preference of preferences) {
      const group = JSON.stringify([preference.kind, preference.project_id]);
      if (!revisions.has(group)) {
        let current = new Map<string, string>();
        try {
          current = attention.currentRevisions(preference.kind, preference.project_id);
        } catch {
          // A kind that cannot be read keeps its preferences as they are, as a failed source shows in the list.
        }
        revisions.set(group, current);
      }
      const current = revisions.get(group)!.get(preference.source_id);
      if (current !== undefined) hashes.set(preference.id, { stored: preference.source_revision, current });
    }
    return hashes;
  },
  write(db, key, value) {
    db.prepare("UPDATE attention_preferences SET source_revision = ? WHERE id = ?").run(value, key);
  },
};

const CLEANUP_SNAPSHOTS: HashHolder = {
  read: openSnapshotFingerprints,
  write(db, key, value) {
    db.prepare("UPDATE outstanding_cleanup_request_items SET source_fingerprint = ? WHERE id = ?").run(value, key);
  },
};

const AGENT_REVIEW_ITEMS: HashHolder = {
  read(db) {
    const open = db
      .prepare("SELECT 1 FROM agent_review_requests WHERE status IN ('pending', 'processing', 'failed') LIMIT 1")
      .get();
    return open ? readers(db).reviews.openItemFingerprints() : new Map();
  },
  write(db, key, value) {
    db.prepare("UPDATE agent_review_request_items SET fingerprint = ? WHERE id = ?").run(value, key);
  },
};

const HOLDERS = [ATTENTION_PREFERENCES, CLEANUP_SNAPSHOTS, AGENT_REVIEW_ITEMS] as const;

type CurrentTimeHashes = ReadonlyArray<ReadonlySet<string>>;

/** A holder whose tables this file lacks (a partial or very old schema) has nothing to carry. */
function currentKeys(db: DatabaseSync, holder: HashHolder): Set<string> {
  try {
    return new Set([...holder.read(db)].filter(([, hash]) => hash.stored === hash.current).map(([key]) => key));
  } catch {
    return new Set();
  }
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
