import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { AttentionKind, ProjectDataTable } from "@work-intelligence/core";
import { AgentReviewService, OPEN_STATUS_LIST } from "./agent-review-service.js";
import { legacyRevisions } from "./attention-legacy-revisions.js";
import { AttentionService } from "./attention-service.js";
import { KnowledgePageService } from "./knowledge-page-service.js";
import { KnowledgeService } from "./knowledge-service.js";
import { openSnapshotFingerprints } from "./outstanding-cleanup-service.js";
import { OPEN_CLEANUP_REQUEST, OPEN_CLEANUP_SNAPSHOTS } from "./outstanding-cleanup-requests.js";
import { ProjectRepository } from "./project-repository.js";
import type { AttentionChoiceCarrier, StoredTimeHashCarrier } from "./schema-migrations.js";
import { quoteIdentifier } from "./stored-times.js";
import { takeTableTriggers, withoutTableTriggers } from "./table-triggers.js";

/*
 * Two hashes are stored over the text of stored times and kept by this module: a cleanup snapshot row's
 * `source_fingerprint` and an Agent review item's `fingerprint` (the item turns stale once either differs). Respelling a source time keeps its instant, so a hash that was current
 * before the respelling is set to the value its sources give after it, in the same transaction (B32 round 3, item 8).
 * A hash that was already out of date stays as it was.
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
  const pages = new KnowledgePageService(db, { checkProjectRoot: unavailable, checkProjectById: unavailable });
  const attention = new AttentionService(db, {
    checkProjectById: unavailable,
    refreshRequests: () => undefined,
    knowledgeInDoubt: (projectId) => knowledge.inDoubt(projectId),
    knowledgeInDoubtOf: (projectId, id) => knowledge.inDoubtOf(projectId, id),
    knowledgeInDoubtByKey: (projectId, ids) => knowledge.inDoubtByKey(projectId, ids),
    knowledgeFacts: (items) => knowledge.reminderFacts(items),
    knowledgeStates: (items) => knowledge.reminderStates(items),
    pages: (projectId) => pages.attentionPages(projectId),
    pagesByKey: (projectId, ids) => pages.remindersAmong(projectId, ids).factsOf(ids),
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
  return { attention, knowledge, pages, reviews };
}

interface StoredChoice {
  id: string;
  kind: AttentionKind;
  project_id: string;
  source_id: string;
  source_revision: string;
}

// What a choice holds from migration 57 to migration 78 when it still suppressed its reminder. No revision has this form,
// so a database that never passes migration 57 with the released formula suppresses nothing.
const KEPT = "1.7:kept";

// A visible preference's revision has no effect (`AttentionService` applies one only while hidden or snoozed) and
// `cleanup` has no reminder. Every project counts: a paused one keeps what its user hid.
const LEGACY_CHOICES = `attention_preferences WHERE state <> 'visible' AND kind <> 'cleanup'`;

function writeChoice(db: DatabaseSync, key: string, value: string): void {
  db.prepare("UPDATE attention_preferences SET source_revision = ? WHERE id = ?").run(value, key);
}

/** An error of the stored data itself: a column that should hold JSON and does not. */
const unreadableData = (error: unknown): boolean =>
  error instanceof SyntaxError || (error as { message?: unknown } | null)?.message === "malformed JSON";

/**
 * `read` of each (kind, project) group, by preference id. A group with unreadable data is read one choice at a time, so
 * only that choice is left out. Every other error ends the upgrade: SQL written for another schema, or a failure that has
 * already rolled the transaction back.
 */
function byGroup(
  db: DatabaseSync,
  choices: readonly StoredChoice[],
  read: (kind: AttentionKind, projectId: string, ids: readonly string[]) => ReadonlyMap<string, string>,
): Map<string, string> {
  const groups = new Map<string, StoredChoice[]>();
  for (const choice of choices) {
    const key = JSON.stringify([choice.kind, choice.project_id]);
    const group = groups.get(key);
    if (group) group.push(choice);
    else groups.set(key, [choice]);
  }
  const values = new Map<string, string>();
  const readInto = (group: readonly StoredChoice[]): void => {
    const { kind, project_id: projectId } = group[0]!;
    const revisions = read(
      kind,
      projectId,
      group.map((choice) => choice.source_id),
    );
    for (const { id, source_id: sourceId } of group) {
      const value = revisions.get(sourceId);
      if (value !== undefined) values.set(id, value);
    }
  };
  const tolerate = (error: unknown): void => {
    if (!unreadableData(error) || !db.isTransaction) throw error;
  };
  for (const group of groups.values()) {
    try {
      readInto(group);
    } catch (error) {
      tolerate(error);
      for (const choice of group) {
        try {
          readInto([choice]);
        } catch (single) {
          tolerate(single);
        }
      }
    }
  }
  return values;
}

function choicesWhere(db: DatabaseSync, condition: string): StoredChoice[] {
  return db
    .prepare(`SELECT id, kind, project_id, source_id, source_revision FROM ${LEGACY_CHOICES} AND ${condition}`)
    .all() as unknown as StoredChoice[];
}

/** Writes local state: no data revision, stamp or queue moves. */
function writeChoices(db: DatabaseSync, values: ReadonlyMap<string, string>): void {
  if (values.size === 0) return;
  withoutTableTriggers(db, "attention_preferences", () => {
    for (const [id, value] of values) writeChoice(db, id, value);
  });
}

/**
 * How stored choices take their present form (#725), in the two migrations that bound it. `current`, before migration 57
 * rewrites anything the released formula reads: the choices whose stored revision is what 1.7.36 computes now, which
 * `mark` then records. `carry`, after the last write: each marked one stores what the user would see now. Every other row
 * is left as it is, and a revision of an old form suppresses nothing; so does a marked one whose facts cannot be read.
 */
export const ATTENTION_CHOICES: AttentionChoiceCarrier = {
  current(db) {
    const choices = choicesWhere(db, "1");
    const released = byGroup(db, choices, (kind, projectId, ids) => legacyRevisions(db, kind, projectId, ids));
    return new Set(choices.flatMap(({ id, source_revision: stored }) => (released.get(id) === stored ? [id] : [])));
  },
  mark(db, current) {
    writeChoices(db, new Map([...(current as ReadonlySet<string>)].map((id) => [id, KEPT])));
  },
  carry(db) {
    const choices = choicesWhere(db, `source_revision = '${KEPT}'`);
    if (choices.length === 0) return;
    const { attention } = readers(db);
    writeChoices(
      db,
      byGroup(db, choices, (...group) => attention.seenRevisions(...group)),
    );
  },
};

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
 * table or column included: these reads run in the upgrade's or the import's write transaction, where an error such as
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

/** A stored value spelled back to the text it had before a respelling. */
export interface SpelledValue {
  readonly table: string;
  readonly id: string;
  readonly column: string;
  readonly value: string;
}

/**
 * The import respells each row of the file in its row pipeline (`importedRow`, both import paths) before any row is
 * written, so the same carrier runs over the written rows: in a savepoint, with every trigger on their tables off, the
 * stored values get the file's time spellings back (`spelledBack`) and the current hashes are read; the savepoint is
 * rolled back, and the hashes that were current are set to what the stored spelling gives (B32 round 4, MF-B). The
 * hashes are read through the services, over several columns and tables and SQL over the stored times, so the
 * spelled-back state has to be written for them to be read.
 *
 * The carry rests on one premise: with the file's spellings back, the state a hash reads is the state the file's hash
 * was computed over. Both hashes read only rows of their holder's own project, so the premise holds exactly for
 * the holder rows of a project the import creates from one project of the file (`carriedIds`, chosen by the import):
 * the target held no row of it. A holder merged into an existing project reads target rows too (a Knowledge item's
 * later Sessions, compared as text against a respelled reference point, #659 red team p1b M-m1), and a hash the
 * target already held was computed over a state without the file's rows (mfix M-a); both are checked against the
 * stored state like any other. With no such row, `spelledBefore` is never iterated; otherwise it is walked once,
 * lazily, each value written as it comes, so the values alive at once are one row's (M-b).
 */
export function carryTimeHashesOverRespelling(
  db: DatabaseSync,
  carriedIds: (table: ProjectDataTable) => readonly string[],
  spelledBefore: Iterable<SpelledValue>,
): void {
  const carried = HOLDERS.map((holder) => new Set(carriedIds(holder.table)));
  if (carried.every((ids) => ids.size === 0)) return;
  let current: CurrentTimeHashes | undefined;
  db.exec("SAVEPOINT carry_time_hashes");
  try {
    const untriggered = new Set<string>();
    const writes = new Map<string, StatementSync>();
    for (const { table, id, column, value } of spelledBefore) {
      if (!untriggered.has(table)) {
        takeTableTriggers(db, table);
        untriggered.add(table);
      }
      const key = JSON.stringify([table, column]);
      let write = writes.get(key);
      if (!write) {
        write = db.prepare(`UPDATE ${quoteIdentifier(table)} SET ${quoteIdentifier(column)} = ? WHERE id = ?`);
        writes.set(key, write);
      }
      write.run(value, id);
    }
    if (writes.size > 0)
      current = HOLDERS.map((holder, index) => {
        const ids = carried[index]!;
        return ids.size === 0 ? ids : new Set([...currentKeys(db, holder)].filter((key) => ids.has(key)));
      });
  } finally {
    // The savepoint goes with a transaction the engine rolled back; undoing it then would replace the reason.
    if (db.isTransaction) db.exec("ROLLBACK TO carry_time_hashes; RELEASE carry_time_hashes");
  }
  if (current) STORED_TIME_HASHES.carry(db, current);
}
