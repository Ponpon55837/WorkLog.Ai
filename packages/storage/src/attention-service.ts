import { createHash, randomUUID } from "node:crypto";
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
  type KnowledgePageRecord,
  type PolicyDecision,
} from "@work-intelligence/core";
import { nowIso, sliceWholeCharacters } from "@work-intelligence/shared";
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
import { isDatabaseSchemaChangedError } from "./schema-write-gate.js";

export interface AttentionDependencies {
  checkProjectById(projectId: string): PolicyDecision;
  refreshRequests(kind: "synthesis" | "backfill"): void;
  knowledgeInDoubt(projectId?: string): InDoubtResult;
  knowledgeInDoubtOf(projectId: string, id: string): InDoubtKnowledge | undefined;
  pages(projectId?: string): {
    items: KnowledgePageRecord[];
    total: number;
    late: ReadonlyMap<string, readonly string[]>;
  };
  explainFailure(error: unknown): unknown;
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
  fingerprint?: string;
};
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
const PRIORITY: Record<AttentionReason, number> = {
  failed: 0,
  review: 0,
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
  fingerprint?: unknown,
): AttentionItem {
  const project = row.project_id ? { projectId: row.project_id, projectName: row.project_name ?? undefined } : {};
  const target = { kind, sourceId: row.source_id, ...(row.project_id ? { projectId: row.project_id } : {}), ...extra };
  const id = JSON.stringify([kind, row.project_id, row.source_id]);
  const sourceRevision = createHash("sha256")
    .update(JSON.stringify([id, row.reason, row.count, row.updated_at, target, fingerprint ?? row.fingerprint]))
    .digest("hex");
  return {
    id,
    kind,
    sourceId: row.source_id,
    ...project,
    title: sliceWholeCharacters(row.title, 0, 500),
    // Not in the revision: what a user hid before this was sent stays hidden.
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    reason: row.reason,
    ...(row.count > 0 ? { count: row.count } : {}),
    updatedAt: row.updated_at,
    sourceRevision,
    target,
  };
}

function knowledgePointer(item: InDoubtKnowledge): AttentionItem {
  return pointer(
    "knowledge",
    {
      source_id: item.id,
      project_id: item.projectId,
      project_name: item.projectName ?? null,
      title: item.title,
      reason: item.review ? "review" : "stale",
      count: item.possiblyStale?.sessionCount ?? 0,
      updated_at: item.review?.at ?? item.possiblyStale?.completedAt ?? item.updatedAt,
    },
    {},
    [item.updatedAt, item.review, item.possiblyStale],
  );
}

export class AttentionPreferenceError extends Error {
  public constructor(public readonly code: "conflict" | "not_found") {
    super(code);
    this.name = "AttentionPreferenceError";
  }
}

export class AttentionService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: AttentionDependencies,
  ) {}

  public list(query: AttentionQuery = {}): AttentionResult {
    if (query.projectId) {
      const decision = this.dependencies.checkProjectById(query.projectId);
      if (!decision.allowed) return refusal(decision, { projectId: query.projectId });
    }
    const items: AttentionItem[] = [];
    const groups: AttentionCoverage[] = [];
    for (const kind of query.kind ? [query.kind] : ATTENTION_KINDS) {
      const result = this.readKindOrUnknown(kind, query.projectId);
      items.push(...result.items);
      groups.push(result.coverage);
    }
    items.sort(
      (a, b) =>
        PRIORITY[a.reason] - PRIORITY[b.reason] || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
    );
    const preferences = items.length
      ? (this.db
          .prepare(
            `SELECT a.* FROM ${byIdList("sqlite_autoindex_attention_preferences_2", "a")}
      ON a.project_id = json_extract(ids.value, '$[1]') AND a.kind = json_extract(ids.value, '$[0]')
        AND a.source_id = json_extract(ids.value, '$[2]')
      CROSS JOIN ${TRACKED_PROJECT_OF("+a.project_id")}`,
          )
          .all(
            JSON.stringify(
              items.filter((item) => item.projectId).map((item) => [item.kind, item.projectId, item.sourceId]),
            ),
          ) as PreferenceRow[])
      : [];
    const byId = new Map(preferences.map((row) => [JSON.stringify([row.kind, row.project_id, row.source_id]), row]));
    const currentTime = Date.now();
    for (const item of items) {
      if (!item.projectId) continue;
      const stored = byId.get(item.id);
      const applies =
        stored?.source_revision === item.sourceRevision &&
        (stored.state === "hidden" ||
          (stored.state === "snoozed" && Date.parse(stored.snoozed_until ?? "") > currentTime));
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
    const minimumTotal = groups.reduce(
      (sum, group) => sum + (group.total ?? items.filter((item) => item.kind === group.kind).length),
      0,
    );
    return {
      outcome: "attention",
      items: visibleItems.slice((pageInfo.page - 1) * pageInfo.pageSize, pageInfo.page * pageInfo.pageSize),
      suppressedCount,
      groups,
      minimumTotal,
      total: groups.every((group) => group.total !== null) ? minimumTotal : null,
      pageInfo,
    };
  }

  public updatePreference(input: UpdateAttentionPreference): AttentionPreferenceResult {
    return runImmediateTransaction(this.db, () => {
      const decision = this.dependencies.checkProjectById(input.projectId);
      if (!decision.allowed) return refusal(decision, { projectId: input.projectId });
      const item = this.sourceItem(input);
      if (!item) throw new AttentionPreferenceError("not_found");
      if (item.sourceRevision !== input.sourceRevision) throw new AttentionPreferenceError("conflict");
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
          input.sourceRevision,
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

  /**
   * The current revision of each item of one kind in one project, by source id, as `updatePreference` checks it (carried
   * across migration 57's respelling, `stored-time-hashes.ts`).
   */
  public currentRevisions(kind: AttentionKind, projectId: string): Map<string, string> {
    const items =
      kind === "knowledge"
        ? this.dependencies.knowledgeInDoubt(projectId).items.map(knowledgePointer)
        : this.readKind(kind, projectId).items;
    return new Map(items.map((item) => [item.sourceId, item.sourceRevision]));
  }

  private sourceItem(input: UpdateAttentionPreference): AttentionItem | undefined {
    if (input.kind === "knowledge") {
      const item = this.dependencies.knowledgeInDoubtOf(input.projectId, input.sourceId);
      return item && knowledgePointer(item);
    }
    return this.readKind(input.kind, input.projectId).items.find(
      (candidate) => candidate.sourceId === input.sourceId && candidate.projectId === input.projectId,
    );
  }

  /** A failed source shows as unknown coverage, never a healthy empty queue; a database a newer build upgraded is told. */
  private readKindOrUnknown(kind: AttentionKind, projectId?: string): ReturnType<AttentionService["readKind"]> {
    try {
      return this.readKind(kind, projectId);
    } catch (error) {
      const failure = this.dependencies.explainFailure(error);
      if (isDatabaseSchemaChangedError(failure)) throw failure;
      return { items: [], coverage: { kind, state: "failed", total: null, examined: 0, available: 0 } };
    }
  }

  private readKind(kind: AttentionKind, projectId?: string): { items: AttentionItem[]; coverage: AttentionCoverage } {
    if (kind === "knowledge") {
      const result = this.dependencies.knowledgeInDoubt(projectId);
      const items = result.items.map(knowledgePointer);
      const complete = result.unchecked === 0;
      return {
        items,
        coverage: {
          kind,
          state: complete ? "complete" : "partial",
          total: complete ? items.length : null,
          examined: result.available - result.unchecked,
          available: result.available,
        },
      };
    }
    if (kind === "knowledge_page") {
      const result = this.dependencies.pages(projectId);
      // Each listed page by its key, then its project's live, finished Sessions after the page's checkpoint as one
      // aggregate per page: a range seek of the Session index. The checkpoint is a (time, id) position and the index
      // holds no id, so the later instants and the later ids of its own instant are two seeks: one comparison of the
      // pair would be evaluated again for every Session passed. Without an id only later instants count.
      // Joined and grouped instead, the Sessions of every page went through a temporary B-tree for the GROUP BY.
      // Cost: the Sessions after each page's checkpoint, and those of its instant.
      const arrivals = (after: string) =>
        `(SELECT json_array(COUNT(s.id),MAX(COALESCE(s.content_updated_at,s.updated_at)),MAX(s.id))
              FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
              WHERE s.project_id=kp.project_id AND s.voided_at IS NULL
                AND COALESCE(json_extract(s.verification_json,'$.status'),'')<>'in_progress' AND ${after})`;
      const revisions = this.db
        .prepare(
          `SELECT kp.id,
             ${arrivals("s.completed_at>COALESCE(kp.covered_through_completed_at,'')")} AS later,
             ${arrivals("s.completed_at=kp.covered_through_completed_at AND s.id>kp.covered_through_session_id")} AS same_instant
        FROM ${byIdList("sqlite_autoindex_knowledge_pages_1", "kp")} ON kp.id = ids.value
        WHERE ${TRACKED_PROJECT_SQL("kp")}`,
        )
        .all(idListJson(result.items.map((page) => page.id))) as Array<{
        id: string;
        later: string;
        same_instant: string;
      }>;
      // What waits for the page: the Sessions after its position, then those of its own instant and the late ones, each
      // part only when it has any. Without them the text is the one released versions stored, so what a user hid in one
      // stays hidden after the upgrade and in an import. No part is a number of this machine alone.
      const waiting = new Map(
        revisions.map(({ id, later, same_instant: sameInstant }) => {
          const late = result.late.get(id);
          return [
            id,
            [later, ...(sameInstant.startsWith("[0,") ? [] : [sameInstant]), ...(late ? [[...late].sort()] : [])],
          ];
        }),
      );
      const items = result.items
        .filter((page) => page.needsReview || page.updateRequestedAt || page.newSessionCount >= 3)
        .map((page) =>
          pointer(
            kind,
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
            [page.version, page.updatedAt, page.checkedThrough, page.reviewSections, ...(waiting.get(page.id) ?? [])],
          ),
        );
      const complete = result.total <= result.items.length;
      return {
        items,
        coverage: {
          kind,
          state: complete ? "complete" : "partial",
          total: complete ? items.length : null,
          examined: result.items.length,
          available: result.total,
        },
      };
    }
    const rows = this.readRows(kind, projectId);
    const total = rows[0]?.total ?? 0;
    const items = rows.map((row) =>
      pointer(kind, row, row.period ? { period: row.period, from: row.range_from, to: row.range_to } : {}),
    );
    return {
      items,
      coverage: {
        kind,
        state: total > rows.length ? "partial" : "complete",
        total,
        examined: rows.length,
        available: total,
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
      const condition = pending
        ? "o.status = 'pending'"
        : "(s.changed_files_confirmed = 0 OR s.verification_json IS NULL)";
      // Each tracked project's pending items drive, each one's Session by its key; for missing details, each tracked
      // project's live Sessions (docs/architecture.md, "資料庫沒有規劃器統計").
      const source = pending
        ? `${perTrackedProject("idx_outstanding_items_project_status", "o", projectId !== undefined)}
          CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = o.source_session_id`
        : perTrackedProject("idx_sessions_project_voided_completed", "s", projectId !== undefined);
      sql = `WITH counts AS (SELECT tracked.value AS project_id, (SELECT name FROM projects WHERE id = tracked.value) AS project_name, COUNT(*) AS count, MAX(s.completed_at) AS updated_at,
        ${pending ? "json_array(COUNT(*),MAX(o.updated_at),MAX(o.id))" : "json_array(COUNT(*),MAX(COALESCE(s.content_updated_at,s.updated_at)),MAX(s.id))"} AS fingerprint
        FROM ${source} WHERE s.voided_at IS NULL AND ${condition}
        GROUP BY tracked.value) SELECT project_id AS source_id, *, '' AS title, '${pending ? "open" : "missing"}' AS reason, COUNT(*) OVER () AS total FROM counts ORDER BY updated_at DESC, source_id DESC LIMIT ?`;
    }
    return this.db.prepare(sql).all(...args, SOURCE_LIMIT) as PointerRow[];
  }
}
