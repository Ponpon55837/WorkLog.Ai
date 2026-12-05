import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { AttentionKind } from "@work-intelligence/core";
import { AgentReviewService, OPEN_STATUS_LIST } from "./agent-review-service.js";
import { AttentionService } from "./attention-service.js";
import { KnowledgePageService } from "./knowledge-page-service.js";
import { KnowledgeService } from "./knowledge-service.js";
import { openSnapshotFingerprints } from "./outstanding-cleanup-service.js";
import { ProjectRepository } from "./project-repository.js";
import type { StoredTimeHashCarrier } from "./schema-migrations.js";
import { isMissingSchemaError } from "./sqlite-errors.js";
import { quoteIdentifier } from "./stored-times.js";

/*
 * Three hashes are stored over the text of stored times: an Attention preference's `source_revision` (it applies while
 * equal to its item's revision), a cleanup snapshot row's `source_fingerprint` and an Agent review item's `fingerprint`
 * (the item turns stale once either differs). Respelling a source time keeps its instant, so a hash that was current
 * before the respelling is set to the value its sources give after it, in the same transaction (B32 round 3, item 8).
 * A hash that was already out of date stays as it was.
 */

type Hashes = Map<string, { stored: string; current: string }>;

interface HashHolder {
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
    getProjectById: (projectId) => projects.getById(projectId),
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

/**
 * `read()`, or `fallback` where SQLite reports a table or column this schema lacks. Every other error is thrown: these
 * reads run inside the upgrade's or the import's write transaction, and an error such as SQLITE_FULL from a sort that
 * spilled to a full temporary folder has already rolled that transaction back. Stepping past it would run the rest of
 * the upgrade in autocommit, leaving the file half old, half new (B32 round 6, S-g).
 */
function unlessSchemaLacks<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch (error) {
    if (isMissingSchemaError(error)) return fallback;
    throw error;
  }
}

const ATTENTION_PREFERENCES: HashHolder = {
  holds: (db) =>
    db
      .prepare(
        `SELECT 1 FROM attention_preferences a JOIN projects p ON p.id = a.project_id AND p.status = 'tracked' LIMIT 1`,
      )
      .get() !== undefined,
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
        // A kind whose sources this schema lacks keeps its preferences as they are.
        revisions.set(
          group,
          unlessSchemaLacks(() => attention.currentRevisions(preference.kind, preference.project_id), new Map()),
        );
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
  holds: (db) =>
    db
      .prepare(
        `SELECT 1 FROM outstanding_cleanup_request_items ci
         JOIN outstanding_cleanup_requests r ON r.id = ci.request_id AND r.status IN ('pending', 'awaiting_review') LIMIT 1`,
      )
      .get() !== undefined,
  read: openSnapshotFingerprints,
  write(db, key, value) {
    db.prepare("UPDATE outstanding_cleanup_request_items SET source_fingerprint = ? WHERE id = ?").run(value, key);
  },
};

const AGENT_REVIEW_ITEMS: HashHolder = {
  holds: (db) =>
    db
      .prepare("SELECT 1 FROM agent_review_requests WHERE status IN (SELECT value FROM json_each(?)) LIMIT 1")
      .get(JSON.stringify(OPEN_STATUS_LIST)) !== undefined,
  read: (db) => readers(db).reviews.openItemFingerprints(),
  write(db, key, value) {
    db.prepare("UPDATE agent_review_request_items SET fingerprint = ? WHERE id = ?").run(value, key);
  },
};

const HOLDERS = [ATTENTION_PREFERENCES, CLEANUP_SNAPSHOTS, AGENT_REVIEW_ITEMS] as const;

type CurrentTimeHashes = ReadonlyArray<ReadonlySet<string>>;

/** A holder whose tables this file lacks (a partial or very old schema) holds nothing. */
function holds(db: DatabaseSync, holder: HashHolder): boolean {
  return unlessSchemaLacks(() => holder.holds(db), false);
}

/** The keys whose stored hash is current; a holder that holds nothing is not read. */
function currentKeys(db: DatabaseSync, holder: HashHolder): Set<string> {
  if (!holds(db, holder)) return new Set();
  return unlessSchemaLacks(
    () => new Set([...holder.read(db)].filter(([, hash]) => hash.stored === hash.current).map(([key]) => key)),
    new Set(),
  );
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

/** A stored value spelled back to the text it had before a respelling. */
export interface SpelledValue {
  readonly table: string;
  readonly id: string;
  readonly column: string;
  readonly value: string;
}

/**
 * The import's respelling (`canonicalizeStoredTimes`) happens on the bundle before its rows are written, so the same
 * carrier runs over the written rows: in a savepoint, with every trigger on their tables off, the values are spelled back
 * as the bundle had them and the current hashes are read; the savepoint is rolled back, and the hashes that were current
 * are set to what the stored spelling gives (B32 round 4, MF-B). Nothing else changes.
 *
 * When no holder holds a row, nothing is spelled back or read (B32 round 5, S-e); otherwise each column's write is
 * prepared once. Every respelled value is still spelled back: the hashes read sources across many tables (an
 * Attention item's revision follows whatever its kind reads), and a value left out would turn a current hash stale.
 */
export function carryTimeHashesOverRespelling(db: DatabaseSync, spelledBefore: readonly SpelledValue[]): void {
  if (spelledBefore.length === 0 || !HOLDERS.some((holder) => holds(db, holder))) return;
  let current: unknown;
  db.exec("SAVEPOINT carry_time_hashes");
  try {
    const tables = [...new Set(spelledBefore.map((value) => value.table))];
    const triggers = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(tables)) as Array<{ name: string }>;
    for (const trigger of triggers) db.exec(`DROP TRIGGER ${quoteIdentifier(trigger.name)}`);
    const writes = new Map<string, StatementSync>();
    for (const { table, id, column, value } of spelledBefore) {
      const key = JSON.stringify([table, column]);
      let write = writes.get(key);
      if (!write) {
        write = db.prepare(`UPDATE ${quoteIdentifier(table)} SET ${quoteIdentifier(column)} = ? WHERE id = ?`);
        writes.set(key, write);
      }
      write.run(value, id);
    }
    current = STORED_TIME_HASHES.current(db);
  } finally {
    db.exec("ROLLBACK TO carry_time_hashes; RELEASE carry_time_hashes");
  }
  STORED_TIME_HASHES.carry(db, current);
}
