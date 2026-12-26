import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  ATTENTION_KINDS,
  type AttentionCoverage,
  type AttentionItem,
  type AttentionKind,
  type AttentionQuery,
  type AttentionReason,
  type AttentionResult,
  type AttentionPreference,
  type AttentionPreferenceResult,
  type UpdateAttentionPreference,
  type PolicyDecision,
} from "@work-intelligence/core";
import { nowIso, sliceWholeCharacters } from "@work-intelligence/shared";
import { isSeen, type ReminderFacts, SEEN_PREFIX, seenRevisionOf, sourceRevisionOf } from "./attention-facts.js";
import { DataRevisionCache } from "./data-revision-cache.js";
import { openForkOf, openForks, type UndecidedFork } from "./knowledge-forks.js";
import type { PageReminders } from "./knowledge-page-service.js";
import { runImmediateTransaction } from "./sqlite-transaction.js";
import { createPageInfo } from "./pagination.js";
import type { InDoubtKnowledge, InDoubtResult } from "./knowledge-service.js";
import {
  byIdList,
  idListJson,
  perTrackedProject,
  PROJECT_NAME_SQL,
  SESSION_COLUMN_SQL,
  TRACKED_PROJECT_OF,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";
import { trackedPendingDecisionsSql } from "./query/pending-decisions.js";
import { throughIndex } from "./database-schema.js";
import { answersReportRequestSql } from "./report-versions.js";
import { refusal } from "./policy-helper.js";

export interface AttentionDependencies {
  checkProjectById(projectId: string): PolicyDecision;
  refreshRequests(kind: "synthesis" | "backfill"): void;
  knowledgeInDoubt(projectId?: string): InDoubtResult;
  knowledgeInDoubtOf(projectId: string, id: string): InDoubtKnowledge | undefined;
  knowledgeInDoubtByKey(projectId: string, ids: readonly string[]): InDoubtKnowledge[];
  knowledgeFacts(items: readonly InDoubtKnowledge[]): ReadonlyMap<string, ReminderFacts>;
  knowledgeStates(items: readonly InDoubtKnowledge[]): ReadonlyMap<string, unknown>;
  pages(projectId?: string): PageReminders & { total: number };
}

type PointerRow = {
  source_id: string;
  project_id: string | null;
  project_name: string | null;
  title: string;
  session_id?: string;
  reason: AttentionReason;
  count: number;
  updated_at: string;
  total: number;
  period?: AttentionItem["target"]["period"];
  range_from?: string;
  range_to?: string;
  /** For a kind counted per project: what changes when its records do (`KindReminders.states`). */
  state?: string | number;
};
/** A listed reminder; the revision a client sends back is taken only for those it gets. */
type Reminder = Omit<AttentionItem, "sourceRevision">;
/**
 * The reminders of one kind, and what those among them are compared by, read when asked and keyed by their id: `facts`
 * against a stored choice, `states` for the revision a client sends back, which reads nothing the reminder is about.
 */
interface KindReminders {
  items: Reminder[];
  coverage: AttentionCoverage;
  facts(items: readonly Reminder[]): ReadonlyMap<string, ReminderFacts>;
  states(items: readonly Reminder[]): ReadonlyMap<string, unknown>;
}
type PreferenceRow = {
  project_id: string;
  kind: AttentionKind;
  source_id: string;
  source_revision: string;
  state: AttentionPreference["state"];
  snoozed_until: string | null;
  revision: number;
};
const SOURCE_LIMIT = 200;
const FORK_NAMED_LIMIT = 3;
const MISSING_DETAILS = "(s.changed_files_confirmed = 0 OR s.verification_json IS NULL)";
/** The records each counted reminder is about, by key: each binds the id list, then the project. */
const ROWS_BY_KEY: Record<"outstanding" | "metadata", string> = {
  // An item that was reopened is a new record: its id and the time it last went back to pending.
  outstanding: `SELECT ids.value AS source_id,
      json_group_array(o.id || '@' || COALESCE((SELECT MAX(e.created_at) FROM outstanding_item_events e
        WHERE e.item_id = o.id AND e.to_status = 'pending' AND e.from_status IS NOT NULL), '')) AS source_ids
    FROM ${byIdList("idx_outstanding_items_project_status", "o")} ON o.project_id = ids.value AND o.status = 'pending'
    CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = o.source_session_id
    WHERE ids.value = ? AND s.voided_at IS NULL GROUP BY ids.value`,
  metadata: `SELECT ids.value AS source_id, json_group_array(s.id) AS source_ids
    FROM ${byIdList("idx_sessions_project_voided_completed", "s")} ON s.project_id = ids.value
    WHERE ids.value = ? AND s.voided_at IS NULL AND ${MISSING_DETAILS} GROUP BY ids.value`,
};
const PRIORITY: Record<AttentionReason, number> = {
  failed: 0,
  review: 0,
  forked: 0,
  pending: 1,
  stale: 2,
  requested: 3,
  new_data: 4,
  missing: 4,
  open: 5,
  processing: 6,
};

function pointer(
  kind: AttentionKind,
  row: Omit<PointerRow, "total">,
  extra: Partial<AttentionItem["target"]> = {},
): Reminder {
  const project = row.project_id ? { projectId: row.project_id, projectName: row.project_name ?? undefined } : {};
  const target = { kind, sourceId: row.source_id, ...(row.project_id ? { projectId: row.project_id } : {}), ...extra };
  return {
    id: JSON.stringify([kind, row.project_id, row.source_id]),
    kind,
    sourceId: row.source_id,
    ...project,
    title: sliceWholeCharacters(row.title, 0, 500),
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    reason: row.reason,
    ...(row.count > 0 ? { count: row.count } : {}),
    updatedAt: row.updated_at,
    target,
  };
}

function knowledgePointer(item: InDoubtKnowledge): Reminder {
  return pointer("knowledge", {
    source_id: item.id,
    project_id: item.projectId,
    project_name: item.projectName ?? null,
    title: item.title,
    reason: item.review ? "review" : "stale",
    count: item.possiblyStale?.sessionCount ?? 0,
    updated_at: item.review?.at ?? item.possiblyStale?.completedAt ?? item.updatedAt,
  });
}

function forkPointer(fork: UndecidedFork): Reminder {
  return pointer(
    "knowledge",
    {
      source_id: fork.id,
      project_id: fork.projectId,
      project_name: fork.projectName,
      title: fork.title,
      reason: "forked",
      count: fork.ruleIds.length,
      updated_at: fork.newestRuleAt,
    },
    { knowledgeIds: fork.ruleIds.slice(0, FORK_NAMED_LIMIT) },
  );
}

/** A fork is about its active rules and nothing else: a new one brings the reminder back, whatever its branch. */
function forkFacts(fork: UndecidedFork): ReminderFacts {
  return { own: ["forked"], related: fork.ruleIds };
}

/** A request is compared by its status and a decision by nothing but its being there. */
function rowFacts(kind: AttentionKind, reason: AttentionReason): ReminderFacts {
  return { own: kind === "decision" ? [] : [reason], related: [] };
}

/** Put away: hidden, or snoozed with time left. */
function choiceStands(stored: PreferenceRow | undefined, now: number): stored is PreferenceRow {
  return stored?.state === "hidden" || (stored?.state === "snoozed" && Date.parse(stored.snoozed_until ?? "") > now);
}

export class AttentionPreferenceError extends Error {
  public constructor(public readonly code: "conflict" | "not_found") {
    super(code);
    this.name = "AttentionPreferenceError";
  }
}

export class AttentionService {
  private readonly forks: DataRevisionCache<UndecidedFork[]>;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: AttentionDependencies,
  ) {
    this.forks = new DataRevisionCache(db);
  }

  public list(query: AttentionQuery = {}): AttentionResult {
    if (query.projectId) {
      const decision = this.dependencies.checkProjectById(query.projectId);
      if (!decision.allowed) return refusal(decision, { projectId: query.projectId });
    }
    const groups: AttentionCoverage[] = [];
    const sources = new Map<AttentionKind, KindReminders>();
    const all: Reminder[] = [];
    const failed = (kind: AttentionKind): AttentionCoverage =>
      // A failed source shows as unknown coverage, never a healthy empty queue.
      ({ kind, state: "failed", total: null, examined: 0, available: 0 });
    for (const kind of query.kind ? [query.kind] : ATTENTION_KINDS) {
      try {
        const source = this.readKind(kind, query.projectId);
        sources.set(kind, source);
        all.push(...source.items);
        groups.push(source.coverage);
      } catch {
        groups.push(failed(kind));
      }
    }
    all.sort(
      (a, b) =>
        PRIORITY[a.reason] - PRIORITY[b.reason] || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
    );
    const preferences = all.length
      ? (this.db
          .prepare(
            `SELECT a.* FROM ${byIdList("sqlite_autoindex_attention_preferences_2", "a")}
      ON a.project_id = json_extract(ids.value, '$[1]') AND a.kind = json_extract(ids.value, '$[0]')
        AND a.source_id = json_extract(ids.value, '$[2]')
      CROSS JOIN ${TRACKED_PROJECT_OF("+a.project_id")}`,
          )
          .all(
            JSON.stringify(
              all.filter((item) => item.projectId).map((item) => [item.kind, item.projectId, item.sourceId]),
            ),
          ) as PreferenceRow[])
      : [];
    const byId = new Map(preferences.map((row) => [JSON.stringify([row.kind, row.project_id, row.source_id]), row]));
    const facts = new Map<string, ReminderFacts>();
    const drop = (kind: AttentionKind, source: KindReminders): void => {
      sources.delete(kind);
      groups[groups.indexOf(source.coverage)] = failed(kind);
    };
    /** Reads what `items` are compared by; a kind whose read fails leaves the list. */
    const readFacts = (items: readonly Reminder[]): boolean => {
      let whole = true;
      for (const [kind, source] of sources) {
        const wanted = items.filter((item) => item.kind === kind && !facts.has(item.id));
        if (wanted.length === 0) continue;
        try {
          for (const [id, found] of source.facts(wanted)) facts.set(id, found);
        } catch {
          drop(kind, source);
          whole = false;
        }
      }
      return whole;
    };
    const currentTime = Date.now();
    const states = new Map<string, unknown>();
    /** Reads what the revisions of `items` are made of; a kind whose read fails leaves the list. */
    const readStates = (items: readonly Reminder[]): boolean => {
      let whole = true;
      for (const [kind, source] of sources) {
        const wanted = items.filter((item) => item.kind === kind && !states.has(item.id));
        if (wanted.length === 0) continue;
        try {
          for (const [id, found] of source.states(wanted)) states.set(id, found);
        } catch {
          drop(kind, source);
          whole = false;
        }
      }
      return whole;
    };
    // What a reminder is about is read only for one with a choice to compare.
    readFacts(
      all.filter((item) => {
        const stored = byId.get(item.id);
        return choiceStands(stored, currentTime) && stored.source_revision.startsWith(SEEN_PREFIX);
      }),
    );
    for (;;) {
      const items = all.filter((item) => sources.has(item.kind));
      for (const item of items) {
        if (!item.projectId) continue;
        const stored = byId.get(item.id);
        const found = facts.get(item.id);
        const applies = choiceStands(stored, currentTime) && !!found && isSeen(stored.source_revision, found);
        item.preference = {
          revision: stored?.revision ?? 0,
          state: applies ? stored.state : "visible",
          ...(applies && stored.snoozed_until ? { snoozedUntil: stored.snoozed_until } : {}),
        };
      }
      const suppressedCount = items.filter((item) => item.preference && item.preference.state !== "visible").length;
      const visibleItems = items.filter((item) =>
        query.view === "suppressed"
          ? item.preference && item.preference.state !== "visible"
          : !item.preference || item.preference.state === "visible",
      );
      const pageInfo = createPageInfo(query.page, query.pageSize, visibleItems.length, 50);
      const shown = visibleItems.slice((pageInfo.page - 1) * pageInfo.pageSize, pageInfo.page * pageInfo.pageSize);
      // A kind that fails here changes what is on the page, so the page is taken again without it.
      if (!readStates(shown)) continue;
      const minimumTotal = groups.reduce(
        (sum, group) => sum + (group.total ?? items.filter((item) => item.kind === group.kind).length),
        0,
      );
      return {
        outcome: "attention",
        items: shown.map((item) => {
          const found = facts.get(item.id);
          return {
            ...item,
            ...(found?.undetermined ? { undetermined: found.undetermined } : {}),
            // One that was gone by the time it was read is refused when its choice arrives.
            sourceRevision: sourceRevisionOf(item.id, states.get(item.id) ?? null),
          };
        }),
        suppressedCount,
        groups,
        minimumTotal,
        total: groups.every((group) => group.total !== null) ? minimumTotal : null,
        pageInfo,
      };
    }
  }

  public updatePreference(input: UpdateAttentionPreference): AttentionPreferenceResult {
    return runImmediateTransaction(this.db, () => {
      const decision = this.dependencies.checkProjectById(input.projectId);
      if (!decision.allowed) return refusal(decision, { projectId: input.projectId });
      const reminder = this.sourceReminder(input);
      if (!reminder) throw new AttentionPreferenceError("not_found");
      const { id, state: seen, facts } = reminder;
      if (sourceRevisionOf(id, seen) !== input.sourceRevision) throw new AttentionPreferenceError("conflict");
      const stored = this.db
        .prepare("SELECT revision FROM attention_preferences WHERE project_id=? AND kind=? AND source_id=?")
        .get(input.projectId, input.kind, input.sourceId) as { revision: number } | undefined;
      if ((stored?.revision ?? 0) !== input.expectedRevision) throw new AttentionPreferenceError("conflict");
      const revision = (stored?.revision ?? 0) + 1;
      const state = input.action === "hide" ? "hidden" : input.action === "snooze" ? "snoozed" : "visible";
      const updatedAt = nowIso();
      const until =
        state === "snoozed" ? new Date(Date.parse(updatedAt) + 7 * 24 * 60 * 60 * 1000).toISOString() : null;
      this.db
        .prepare(
          `INSERT INTO attention_preferences (id,project_id,kind,source_id,source_revision,state,snoozed_until,revision,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,kind,source_id) DO UPDATE SET
        source_revision=excluded.source_revision,state=excluded.state,snoozed_until=excluded.snoozed_until,revision=excluded.revision,updated_at=excluded.updated_at`,
        )
        .run(
          randomUUID(),
          input.projectId,
          input.kind,
          input.sourceId,
          seenRevisionOf(facts),
          state,
          until,
          revision,
          updatedAt,
        );
      return {
        outcome: "attention_preference",
        preference: { revision, state, ...(until ? { snoozedUntil: until } : {}) },
      };
    });
  }

  /** By source id. */
  private countedFactsByKey(
    kind: keyof typeof ROWS_BY_KEY,
    projectId: string,
    ids: readonly string[],
  ): ReadonlyMap<string, ReminderFacts> {
    const rows = this.db.prepare(ROWS_BY_KEY[kind]).all(idListJson(ids), projectId) as Array<{
      source_id: string;
      source_ids: string;
    }>;
    return new Map(
      rows.map(({ source_id: sourceId, source_ids: about }) => [
        sourceId,
        { own: [], related: JSON.parse(about) as string[] },
      ]),
    );
  }

  private sourceReminder(
    input: UpdateAttentionPreference,
  ): { id: string; state: unknown; facts: ReminderFacts } | undefined {
    if (input.kind === "knowledge") {
      const fork = openForkOf(this.db, input.projectId, input.sourceId);
      if (fork) return { id: forkPointer(fork).id, state: fork.ruleIds, facts: forkFacts(fork) };
      const item = this.dependencies.knowledgeInDoubtOf(input.projectId, input.sourceId);
      const facts = item && this.dependencies.knowledgeFacts([item]).get(item.id);
      return (
        facts && { id: knowledgePointer(item).id, state: this.dependencies.knowledgeStates([item]).get(item.id), facts }
      );
    }
    const source = this.readKind(input.kind, input.projectId);
    const item = source.items.find(
      (candidate) => candidate.sourceId === input.sourceId && candidate.projectId === input.projectId,
    );
    const facts = item && source.facts([item]).get(item.id);
    return facts && { id: item.id, state: source.states([item]).get(item.id), facts };
  }

  private readKind(kind: AttentionKind, projectId?: string): KindReminders {
    if (kind === "knowledge") return this.knowledgeReminders(projectId);
    if (kind === "knowledge_page") return this.pageReminders(projectId);
    const rows = this.readRows(kind, projectId);
    const total = rows[0]?.total ?? 0;
    const counted = kind === "outstanding" || kind === "metadata" ? kind : undefined;
    return {
      items: rows.map((row) =>
        pointer(kind, row, row.period ? { period: row.period, from: row.range_from, to: row.range_to } : {}),
      ),
      coverage: {
        kind,
        state: total > rows.length ? "partial" : "complete",
        total,
        examined: rows.length,
        available: total,
      },
      states: (items) =>
        new Map(
          items.map((item) => [
            item.id,
            counted
              ? [item.count, rows.find((row) => row.source_id === item.sourceId)!.state]
              : rowFacts(kind, item.reason).own,
          ]),
        ),
      // A project's count is compared by the records it is over, so those are read by key.
      facts: (items) =>
        new Map(
          items.flatMap((item) => {
            const found = counted
              ? this.countedFactsByKey(counted, item.projectId!, [item.sourceId]).get(item.sourceId)
              : rowFacts(kind, item.reason);
            return found ? [[item.id, found] as const] : [];
          }),
        ),
    };
  }

  private knowledgeReminders(projectId?: string): KindReminders {
    const result = this.dependencies.knowledgeInDoubt(projectId);
    const listed = new Map(result.items.map((item) => [item.id, item]));
    // The list compares every record under one budget. One put away that it left out is compared by itself, so a
    // record that can be compared is never passed over.
    if (result.unchecked > 0)
      for (const [project, ids] of this.putAwayKnowledge(projectId)) {
        const left = ids.filter((id) => {
          const item = listed.get(id);
          return !item || item.stalenessUnchecked;
        });
        for (const item of this.dependencies.knowledgeInDoubtByKey(project, left)) listed.set(item.id, item);
      }
    // An item both forked and in doubt shows the fork: the two would share one id and one stored choice.
    const forks = new Map(
      this.forks.get(projectId ?? "*", () => openForks(this.db, projectId)).map((fork) => [fork.id, fork]),
    );
    const rules = new Set([...forks.values()].flatMap(({ ruleIds }) => ruleIds));
    const items: Reminder[] = [
      ...[...forks.values()].map(forkPointer),
      ...[...listed.values()]
        .filter(({ id }) => !forks.has(id))
        .map((item): Reminder => ({ ...knowledgePointer(item), ...(rules.has(item.id) ? { forked: true } : {}) })),
    ];
    const inDoubt = (item: Reminder) => !forks.has(item.sourceId);
    const complete = result.unchecked === 0;
    /** The records of `wanted`, one the list's shared budget left out compared again by itself. */
    const compared = (wanted: readonly Reminder[]): InDoubtKnowledge[] => {
      const asked = wanted.map((item) => listed.get(item.sourceId)!);
      const left = asked.filter((item) => item.stalenessUnchecked);
      for (const project of new Set(left.map((item) => item.projectId))) {
        const ids = left.filter((item) => item.projectId === project).map((item) => item.id);
        for (const item of this.dependencies.knowledgeInDoubtByKey(project, ids)) listed.set(item.id, item);
      }
      return asked.map((item) => listed.get(item.id)!);
    };
    return {
      items,
      coverage: {
        kind: "knowledge",
        state: complete ? "complete" : "partial",
        total: complete ? items.length : null,
        examined: result.available - result.unchecked,
        available: result.available,
      },
      facts: (wanted) => {
        const facts = this.dependencies.knowledgeFacts(compared(wanted.filter(inDoubt)));
        return new Map(
          wanted.map((item) => {
            const fork = forks.get(item.sourceId);
            return [item.id, fork ? forkFacts(fork) : facts.get(item.sourceId)!];
          }),
        );
      },
      states: (wanted) => {
        const states = this.dependencies.knowledgeStates(compared(wanted.filter(inDoubt)));
        return new Map(wanted.map((item) => [item.id, forks.get(item.sourceId)?.ruleIds ?? states.get(item.sourceId)]));
      },
    };
  }

  /** The Knowledge of the tracked projects in scope whose reminder is hidden or snoozed, by project. */
  private putAwayKnowledge(projectId?: string): Map<string, string[]> {
    const rows = this.db
      .prepare(
        `SELECT a.project_id, a.source_id FROM attention_preferences a
         CROSS JOIN ${TRACKED_PROJECT_OF("+a.project_id")}
         WHERE a.kind = 'knowledge' AND a.state <> 'visible'${projectId ? " AND a.project_id = ?" : ""}`,
      )
      .all(...(projectId ? [projectId] : [])) as Array<{ project_id: string; source_id: string }>;
    const byProject = new Map<string, string[]>();
    for (const { project_id: project, source_id: sourceId } of rows) {
      const ids = byProject.get(project);
      if (ids) ids.push(sourceId);
      else byProject.set(project, [sourceId]);
    }
    return byProject;
  }

  private pageReminders(projectId?: string): KindReminders {
    const result = this.dependencies.pages(projectId);
    const items = result.items.map((page) =>
      pointer(
        "knowledge_page",
        {
          source_id: page.id,
          project_id: page.projectId,
          project_name: null,
          title: page.title,
          reason: page.needsReview ? "review" : page.updateRequestedAt ? "requested" : "new_data",
          count: page.newSessionCount,
          updated_at: page.updateRequestedAt ?? page.updatedAt,
        },
        { slug: page.slug },
      ),
    );
    const complete = result.total <= result.examined;
    return {
      items,
      coverage: {
        kind: "knowledge_page",
        state: complete ? "complete" : "partial",
        total: complete ? items.length : null,
        examined: result.examined,
        available: result.total,
      },
      facts: (wanted) => {
        const facts = result.factsOf(wanted.map((item) => item.sourceId));
        return new Map(wanted.map((item) => [item.id, facts.get(item.sourceId)!]));
      },
      states: (wanted) => {
        const states = result.revisionsOf(wanted.map((item) => item.sourceId));
        return new Map(wanted.map((item) => [item.id, states.get(item.sourceId)]));
      },
    };
  }

  private readRows(kind: Exclude<AttentionKind, "knowledge" | "knowledge_page">, projectId?: string): PointerRow[] {
    const scope = projectId ? "AND r.project_id = ?" : "";
    const args: SQLInputValue[] = projectId ? [projectId] : [];
    let sql: string;
    if (kind === "synthesis" || kind === "backfill") {
      this.dependencies.refreshRequests(kind);
      // A report request is shown unless a later request answers it (`answersReportRequestSql`); a backfill request
      // unless it is not the latest of its scope.
      const columns = `r.id, r.project_id, r.status, r.source_session_ids_json, r.requested_at${
        kind === "synthesis" ? ", r.period, r.range_from, r.range_to" : ""
      }`;
      const ranked =
        kind === "synthesis"
          ? `SELECT ${columns} FROM report_synthesis_requests r NOT INDEXED
             WHERE NOT EXISTS (SELECT 1 FROM ${throughIndex("idx_report_synthesis_requests_scope", "b")}
               WHERE ${answersReportRequestSql("b", "r")})`
          : `SELECT ${columns} FROM (SELECT r.*, ROW_NUMBER() OVER (PARTITION BY scope_type, project_id ORDER BY requested_at DESC, id DESC) AS rank
             FROM metadata_backfill_requests r NOT INDEXED) r WHERE r.rank = 1`;
      sql = `WITH ranked AS (${ranked}), eligible AS (
        SELECT r.id AS source_id, r.project_id, ${PROJECT_NAME_SQL("r")} AS project_name, '' AS title, r.status AS reason,
          json_array_length(r.source_session_ids_json) AS count, r.requested_at AS updated_at
          ${kind === "synthesis" ? ", r.period, r.range_from, r.range_to" : ""}
        FROM ranked r
        WHERE r.status IN ('pending','processing','failed') AND (r.project_id IS NULL OR ${TRACKED_PROJECT_SQL("r")}) ${scope}
          AND NOT EXISTS (SELECT 1 FROM json_each(r.source_session_ids_json) j
            WHERE (SELECT s.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("s")} AND (r.project_id IS NULL OR s.project_id = r.project_id)
              FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = j.value) IS NOT 1)
      ) SELECT *, COUNT(*) OVER () AS total FROM eligible ORDER BY updated_at DESC, source_id DESC LIMIT ?`;
    } else if (kind === "decision") {
      sql = `SELECT d.id AS source_id, d.project_id, ${PROJECT_NAME_SQL("d")} AS project_name, substr(d.text,1,500) AS title, d.session_id, 'pending' AS reason, 1 AS count, ${SESSION_COLUMN_SQL("d", "completed_at")} AS updated_at, COUNT(*) OVER () AS total
        ${trackedPendingDecisionsSql(projectId !== undefined)}
        ORDER BY updated_at DESC, source_id DESC LIMIT ?`;
    } else {
      const pending = kind === "outstanding";
      const condition = pending ? "o.status = 'pending'" : MISSING_DETAILS;
      // Each tracked project's pending items drive, each one's Session by its key; for missing details, each tracked
      // project's live Sessions (docs/architecture.md, "資料庫沒有規劃器統計").
      const source = pending
        ? `${perTrackedProject("idx_outstanding_items_project_status", "o", projectId !== undefined)}
          CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = o.source_session_id`
        : perTrackedProject("idx_sessions_project_voided_completed", "s", projectId !== undefined);
      // Besides the count: a record added or rewritten raises the newest write of the Sessions. Every change of an item's
      // status adds an event, so the newest event tells a reopened item from the one that left; an item added adds a row.
      const state = pending
        ? `json_array(MAX(s.change_seq), MAX(o.rowid),
            (SELECT MAX(e.rowid) FROM outstanding_item_events e WHERE e.project_id = tracked.value))`
        : "MAX(s.change_seq)";
      sql = `WITH counts AS (SELECT tracked.value AS project_id, (SELECT name FROM projects WHERE id = tracked.value) AS project_name, COUNT(*) AS count, MAX(s.completed_at) AS updated_at,
          ${state} AS state
        FROM ${source} WHERE s.voided_at IS NULL AND ${condition}
        GROUP BY tracked.value) SELECT project_id AS source_id, *, '' AS title, '${pending ? "open" : "missing"}' AS reason, COUNT(*) OVER () AS total FROM counts ORDER BY updated_at DESC, source_id DESC LIMIT ?`;
    }
    return this.db.prepare(sql).all(...args, SOURCE_LIMIT) as PointerRow[];
  }
}
