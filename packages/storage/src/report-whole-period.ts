import type { DatabaseSync } from "node:sqlite";
import type {
  PageInfo,
  ReportDecision,
  ReportEvidence,
  ReportInsight,
  ReportVerificationStatus,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { createPageInfo } from "./pagination.js";
import { throughIndex } from "./database-schema.js";
import { PROJECT_NAME_SQL, SESSION_TITLE_SQL, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
import {
  buildSourceReportEvidence,
  filterReportEvidence,
  type ReportEvidenceFilter,
} from "./report-source-evidence.js";

/*
 * What a report reads over the whole period when it lists only part of it. SQL counts over every Session of the period;
 * rows carry counts, flags and sort keys, and text is read only for what the answer shows.
 */

/** The period's Sessions, as the report's session filter gives them. */
export interface ReportSessionFilter {
  from: string;
  sql: string;
  parameters: string[];
}

/** What the report derives from one Session without its text. */
interface ReportSessionFacts {
  status: string;
  gaps: boolean;
  files: boolean;
  snapshot: boolean;
  verified: boolean;
  noted: boolean;
  /** Started before the period. */
  earlier: boolean;
}

/** The Sessions of one combination of facts: how many, and the earliest of them in the list's order. */
export interface ReportFactGroup {
  facts: ReportSessionFacts;
  count: number;
  first: Array<{ id: string; position: number }>;
}

type FactsRow = {
  id: string;
  status: string;
  gaps: number;
  files: number;
  snapshot: number;
  verified: number;
  noted: number;
  earlier: number;
};

type AttachedRow = Parameters<typeof buildSourceReportEvidence>[3][number];

export const REPORT_VERIFICATION_JSON = "CASE WHEN json_valid(s.verification_json) THEN s.verification_json END";
export const REPORT_CHANGED_FILES_COUNT_SQL =
  "json_array_length(CASE WHEN json_valid(s.changed_files_json) THEN s.changed_files_json ELSE '[]' END)";
/** How many Sessions one read of a text search over the period's evidence takes. */
const EVIDENCE_SEARCH_BATCH_LIMIT = 200;
/** Newest completion first, the order the report lists Sessions in. */
const LISTED_ORDER = "completed_at DESC, walk_seq DESC";
const FACT_COLUMNS = "status, gaps, files, snapshot, verified, noted, earlier";

/** One row per Session of the period: its id, sort keys and facts. Binds `earlierThan`, then the filter. */
function factsSql(filter: ReportSessionFilter): string {
  return `SELECT s.id, s.completed_at, s.walk_seq,
      COALESCE(json_extract(${REPORT_VERIFICATION_JSON}, '$.status'), 'not_supplied') AS status,
      COALESCE(json_array_length(${REPORT_VERIFICATION_JSON}, '$.gaps'), 0) > 0 AS gaps,
      COALESCE(${REPORT_CHANGED_FILES_COUNT_SQL}, 0) > 0 AS files,
      EXISTS (SELECT 1 FROM ${throughIndex("idx_snapshots_session_captured", "rs")}
              WHERE rs.session_id = s.id AND ${TRACKED_PROJECT_SQL("rs")}) AS snapshot,
      COALESCE(json_type(${REPORT_VERIFICATION_JSON}), 'null') <> 'null' AS verified,
      EXISTS (SELECT 1 FROM ${throughIndex("idx_events_session_occurred", "e")}
              WHERE e.session_id = s.id AND e.type IN ('verification', 'note', 'closing')) AS noted,
      COALESCE(s.started_at < ?, 0) AS earlier
    FROM ${filter.from}
    WHERE ${filter.sql}`;
}

function factsOf(row: FactsRow): ReportSessionFacts {
  return {
    status: row.status,
    gaps: row.gaps === 1,
    files: row.files === 1,
    snapshot: row.snapshot === 1,
    verified: row.verified === 1,
    noted: row.noted === 1,
    earlier: row.earlier === 1,
  };
}

/** Every Session of the period counted by its facts, with the first `listed` ids of each combination. */
export function readPeriodFactGroups(
  db: DatabaseSync,
  filter: ReportSessionFilter,
  earlierThan: string,
  listed: number,
): ReportFactGroup[] {
  const rows = db
    .prepare(
      `SELECT id, completed_at, walk_seq, ${FACT_COLUMNS}, count FROM (
         SELECT id, completed_at, walk_seq, ${FACT_COLUMNS},
           ROW_NUMBER() OVER facts AS place,
           COUNT(*) OVER (facts ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS count
         FROM (${factsSql(filter)})
         WINDOW facts AS (PARTITION BY ${FACT_COLUMNS} ORDER BY ${LISTED_ORDER})
       ) WHERE place <= ?`,
    )
    .all(earlierThan, ...filter.parameters, listed) as Array<
    FactsRow & { completed_at: string; walk_seq: number; count: number }
  >;
  // Put into the list's order here: ordering them in SQL would sort the period a second time.
  rows.sort((left, right) =>
    left.completed_at === right.completed_at
      ? right.walk_seq - left.walk_seq
      : right.completed_at < left.completed_at
        ? -1
        : 1,
  );
  const groups = new Map<string, ReportFactGroup>();
  for (const [position, row] of rows.entries()) {
    const facts = factsOf(row);
    const key = JSON.stringify(facts);
    const group = groups.get(key) ?? { facts, count: row.count, first: [] };
    group.first.push({ id: row.id, position });
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** The first `listed` Sessions of these groups, in the list's order. */
export function firstSessionIds(groups: readonly ReportFactGroup[], listed: number): string[] {
  return groups
    .flatMap((group) => group.first)
    .sort((left, right) => left.position - right.position)
    .slice(0, listed)
    .map((entry) => entry.id);
}

export function sessionCountOf(groups: readonly ReportFactGroup[]): number {
  return groups.reduce((sum, group) => sum + group.count, 0);
}

const RISKS = [
  {
    key: "not_supplied",
    kind: "verification",
    label: "Verification 尚未回報",
    detail: (count: number) => `${count} 個 Session 沒有結構化 verification；不能只根據文件內容推測結果。`,
  },
  {
    key: "not_run",
    kind: "verification",
    label: "Verification 明確標示未執行",
    detail: (count: number) =>
      `${count} 個 Session 由 Agent 明確回報 verification 尚未執行；Agent 應再確認是否能補回 passed 或 failed。`,
  },
  {
    key: "failed",
    kind: "verification",
    label: "Verification 失敗",
    detail: (count: number) => `${count} 個 Session 回報 failed，請回到來源工作檢查驗證事件。`,
  },
  {
    key: "partial",
    kind: "verification",
    label: "Verification 部分驗證",
    detail: (count: number) =>
      `${count} 個 Session 回報 passed，但列出未驗證的範圍（verification.gaps）；這是當時的涵蓋範圍，之後可能已由其他 Session 補驗。`,
  },
  {
    key: "missingHandoff",
    kind: "metadata",
    label: "Handoff snapshot 未保存",
    detail: (count: number) => `${count} 個 Session 沒有可追溯的 raw handoff snapshot。`,
  },
  {
    key: "missingFiles",
    kind: "metadata",
    label: "變更檔案 metadata 未提供",
    detail: (count: number) =>
      `${count} 個 Session 沒有 changed files metadata；請由 Agent 檢查工作樹後補回，這不代表工作沒有完成。`,
  },
] as const;

type RiskKey = (typeof RISKS)[number]["key"];

function riskKeysOf(facts: ReportSessionFacts): RiskKey[] {
  const keys: RiskKey[] = [];
  const status = facts.status as ReportVerificationStatus;
  if (status === "failed" || status === "not_run") keys.push(status);
  else if (status !== "passed" && status !== "in_progress") keys.push("not_supplied");
  if (status === "passed" && facts.gaps) keys.push("partial");
  if (!facts.snapshot) keys.push("missingHandoff");
  if (!facts.files) keys.push("missingFiles");
  return keys;
}

/** Every Session counts; the first `listed` of each risk, in the Sessions' order, are named. */
export function sessionRisks(groups: readonly ReportFactGroup[], listed: number): ReportInsight[] {
  const found = groups.map((group) => ({ group, keys: riskKeysOf(group.facts) }));
  return RISKS.flatMap((risk): ReportInsight[] => {
    const matching = found.filter((entry) => entry.keys.includes(risk.key)).map((entry) => entry.group);
    const count = sessionCountOf(matching);
    if (count === 0) return [];
    const ids = firstSessionIds(matching, listed);
    return [
      {
        kind: risk.kind,
        label: risk.label,
        detail: risk.detail(count),
        sourceSessionIds: ids,
        ...(count > ids.length ? { sourceSessionCount: count } : {}),
      },
    ];
  });
}

/** The period's newest `limit` note and closing events, and how many there are. */
export function readPeriodDecisions(
  db: DatabaseSync,
  filter: ReportSessionFilter,
  limit: number,
): { decisions: ReportDecision[]; total: number } {
  const rows = db
    .prepare(
      `SELECT s.id AS session_id, s.title AS session_title, ${PROJECT_NAME_SQL("s")} AS project_name,
              e.summary, e.occurred_at, COUNT(*) OVER () AS total
       FROM ${filter.from}
       CROSS JOIN ${throughIndex("idx_events_session_occurred", "e")} ON e.session_id = s.id
       WHERE ${filter.sql} AND e.type IN ('note', 'closing')
       ORDER BY e.occurred_at DESC, e.id DESC
       LIMIT ?`,
    )
    .all(...filter.parameters, limit) as Array<{
    session_id: string;
    session_title: string;
    project_name: string | null;
    summary: string;
    occurred_at: string;
    total: number;
  }>;
  return {
    decisions: rows.map((row) => ({
      sessionId: row.session_id,
      sessionTitle: row.session_title,
      projectName: row.project_name ?? undefined,
      summary: row.summary,
      occurredAt: row.occurred_at,
    })),
    total: rows[0]?.total ?? 0,
  };
}

export type ListedSession = { id: string; facts: ReportSessionFacts };

/**
 * The period's Sessions one at a time, in the list's order: the listed ones, then the rest, which are read only when a
 * caller walks past the list.
 */
export function* walkPeriodSessions(
  db: DatabaseSync,
  filter: ReportSessionFilter,
  earlierThan: string,
  listed: readonly ListedSession[],
): Generator<ListedSession> {
  yield* listed;
  const statement = db.prepare(`SELECT id, ${FACT_COLUMNS} FROM (${factsSql(filter)}) ORDER BY ${LISTED_ORDER}`);
  let position = 0;
  for (const row of statement.iterate(earlierThan, ...filter.parameters)) {
    if (position++ < listed.length) continue;
    const facts = row as unknown as FactsRow;
    yield { id: facts.id, facts: factsOf(facts) };
  }
}

/**
 * The attached evidence of the period's Sessions that the filter keeps, oldest capture first: how many, and the
 * `size` of them after the first `skip`. A text search reads them all; otherwise SQL counts and cuts.
 */
function readPeriodAttached(
  db: DatabaseSync,
  filter: ReportSessionFilter,
  wanted: ReportEvidenceFilter,
): { total: number; slice: (offset: number, limit: number) => ReportEvidence[] } {
  if (wanted.evidenceKind && wanted.evidenceKind !== "attached") return { total: 0, slice: () => [] };
  const from = `FROM ${filter.from}
       CROSS JOIN ${throughIndex("idx_evidence_session_live", "e")} ON e.session_id = s.id
       WHERE ${filter.sql} AND e.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("e")}`;
  const select = `SELECT e.id, e.session_id, e.kind, e.reference, e.summary,
              ${SESSION_TITLE_SQL("e")} AS session_title, ${PROJECT_NAME_SQL("e")} AS project_name
       ${from}
       ORDER BY e.captured_at ASC, e.id ASC`;
  const evidenceOf = (rows: AttachedRow[]) =>
    filterReportEvidence(buildSourceReportEvidence([], new Map(), new Map(), rows), wanted);
  if (wanted.evidenceQuery?.trim()) {
    const found = evidenceOf(db.prepare(select).all(...filter.parameters) as AttachedRow[]);
    return { total: found.length, slice: (skip, size) => found.slice(skip, skip + size) };
  }
  const { total } = db.prepare(`SELECT COUNT(*) AS total ${from}`).get(...filter.parameters) as { total: number };
  return {
    total,
    // Walked from the first row: the page is cut without holding the rows before it.
    slice: (skip, size) => {
      const rows: AttachedRow[] = [];
      if (size <= 0 || skip >= total) return [];
      let position = 0;
      for (const row of db.prepare(select).iterate(...filter.parameters)) {
        if (position++ >= skip) rows.push(row as unknown as AttachedRow);
        if (rows.length === size) break;
      }
      return evidenceOf(rows);
    },
  };
}

/** How many entries of the wanted kind a Session has, from its facts alone; a text search cannot be counted this way. */
function entriesOf(facts: ReportSessionFacts, wanted: ReportEvidenceFilter): number {
  const present = { handoff: facts.snapshot, verification: facts.verified, "changed-files": facts.files };
  return Object.entries({ ...present, event: facts.noted }).filter(
    ([kind, has]) => has && (!wanted.evidenceKind || wanted.evidenceKind === kind),
  ).length;
}

/**
 * The evidence of the whole period, counted and paged: the Sessions' own entries in the Sessions' order, then the
 * attached ones. Only the Sessions that hold a shown entry are read; a text search reads every Session in batches,
 * holding one batch of records at a time. `paged` false counts without reading a page.
 */
export function readPeriodEvidence(
  db: DatabaseSync,
  filter: ReportSessionFilter,
  groups: readonly ReportFactGroup[],
  sessions: () => Iterable<ListedSession>,
  options: ReportEvidenceFilter & { page?: number; pageSize?: number },
  readSessions: (ids: readonly string[]) => WorkSessionRecord[],
  evidenceOf: (sessions: readonly WorkSessionRecord[]) => ReportEvidence[],
  paged: boolean,
): { evidence: ReportEvidence[]; pageInfo: PageInfo } {
  const read = (ids: readonly string[]) => filterReportEvidence(evidenceOf(readSessions(ids)), options);
  let ofSessions = groups.reduce((sum, group) => sum + group.count * entriesOf(group.facts, options), 0);
  /** Each Session with how many entries it has, in the list's order. */
  let counted = function* (): Generator<[string, number]> {
    for (const session of sessions()) yield [session.id, entriesOf(session.facts, options)];
  };
  if (options.evidenceQuery?.trim()) {
    const ids = Array.from(sessions(), (session) => session.id);
    const counts: Array<[string, number]> = [];
    ofSessions = 0;
    for (let start = 0; start < ids.length; start += EVIDENCE_SEARCH_BATCH_LIMIT) {
      const batch = ids.slice(start, start + EVIDENCE_SEARCH_BATCH_LIMIT);
      const found = new Map<string, number>();
      for (const item of read(batch)) found.set(item.sessionId, (found.get(item.sessionId) ?? 0) + 1);
      for (const id of batch) {
        const count = found.get(id) ?? 0;
        ofSessions += count;
        counts.push([id, count]);
      }
    }
    counted = function* () {
      yield* counts;
    };
  }
  const attached = readPeriodAttached(db, filter, options);
  const pageInfo = createPageInfo(options.page, options.pageSize, ofSessions + attached.total, 100);
  if (!paged) return { evidence: [], pageInfo };
  const from = (pageInfo.page - 1) * pageInfo.pageSize;
  const to = from + pageInfo.pageSize;
  const ids: string[] = [];
  let before = 0;
  let skipped = 0;
  if (from < ofSessions) {
    for (const [id, count] of counted()) {
      if (before + count > from && count > 0) {
        if (ids.length === 0) skipped = from - before;
        ids.push(id);
      }
      before += count;
      if (before >= to) break;
    }
  }
  const own = ids.length ? read(ids).slice(skipped, skipped + pageInfo.pageSize) : [];
  const attachedFrom = Math.max(0, from - ofSessions);
  return {
    evidence: [...own, ...attached.slice(attachedFrom, Math.max(0, to - ofSessions) - attachedFrom)],
    pageInfo,
  };
}
