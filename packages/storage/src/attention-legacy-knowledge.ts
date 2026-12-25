/**
 * What releases before 1.8 computed about the Knowledge in doubt, frozen from 1.7.36 (`knowledge-service.ts` there): the
 * stored revision of a hidden Knowledge reminder is a digest over `updatedAt`, `review` and `possiblyStale`. Only the
 * pure matching and indexing modules are shared with the present services.
 */
import type { DatabaseSync } from "node:sqlite";
import {
  MAX_APPLIES_TO_ENTRIES,
  MAX_APPLIES_TO_ENTRY_LENGTH,
  type KnowledgeReview,
  type KnowledgeStaleness,
} from "@work-intelligence/core";
import {
  chargeAppliesTo,
  classifyAppliesTo,
  createAppliesToBudget,
  MAX_STORED_CHANGED_FILES_JSON_BYTES,
  normalizedAppliesTo,
  type AppliesToBudget,
} from "./applies-to-match.js";
import {
  appliesToBreadthOf,
  BREADTH_SCAN_LIMIT,
  breadthWindowOf,
  FOCUSED_SESSION_SQL,
  isBroadAppliesTo,
  touchedInWindow,
  type BreadthWindow,
} from "./knowledge-breadth.js";
import { directFlags, knowledgeTextRows, mentionSetOf, type KnowledgeText } from "./knowledge-mentions.js";
import { LaterChangeIndex, stalenessUnitLimits, type PatternCoverage } from "./later-change-index.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import type { PathContext } from "./search-text.js";
import { parseJson } from "./stored-json.js";

export interface ReleasedKnowledge {
  id: string;
  updatedAt: string;
  review?: KnowledgeReview;
  possiblyStale?: KnowledgeStaleness;
}

interface Subject {
  id: string;
  projectId: string;
  appliesTo: string[];
  createdAt: string;
  updatedAt: string;
  lastConfirmedAt?: string;
  lastConfirmedSessionId?: string;
  sessionId?: string;
  review?: KnowledgeReview;
}

interface Row {
  id: string;
  project_id: string;
  session_id: string | null;
  created_at: string;
  updated_at: string;
  applies_to_json: string | null;
  last_confirmed_at: string | null;
  last_confirmed_session_id: string | null;
  review_json: string | null;
}

type StalenessSubject = Subject;

interface ItemPatterns {
  patterns: string[];
  skipped: boolean;
}

interface StalenessSignals {
  possiblyStale?: KnowledgeStaleness;
  broadChangesSince?: number;
}

interface LaterChanges {
  coverage: PatternCoverage[];
  touched: Set<number>;
}

interface LaterSplit {
  focused: number[];
  direct: ReadonlySet<number>;
}

function projectOf(db: DatabaseSync, projectId: string): { name: string; rootPath: string } | undefined {
  return db.prepare("SELECT name, root_path AS rootPath FROM projects WHERE id = ?").get(projectId) as
    { name: string; rootPath: string } | undefined;
}

/** A confirmation recorded for a Session that finished before the Knowledge existed does not move the baseline back. */
function stalenessSince(knowledge: StalenessSubject): string {
  return knowledge.lastConfirmedAt && knowledge.lastConfirmedAt > knowledge.createdAt
    ? knowledge.lastConfirmedAt
    : knowledge.createdAt;
}

function itemPatterns(knowledge: StalenessSubject, contexts: PathContext[], budget: AppliesToBudget): ItemPatterns {
  // 1.7.36 compared at most this many entries of this length, and left a longer list unchecked.
  const skipped =
    knowledge.appliesTo.length > MAX_APPLIES_TO_ENTRIES ||
    knowledge.appliesTo.some((raw) => typeof raw === "string" && raw.length > MAX_APPLIES_TO_ENTRY_LENGTH);
  const patterns = [
    ...new Set(normalizedAppliesTo(knowledge.appliesTo, contexts, budget).map((entry) => entry.pattern)),
  ];
  return { patterns, skipped };
}

function lowerBound(values: Int32Array, target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle]! >= target) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

function laterChanges(
  knowledge: StalenessSubject,
  patterns: readonly string[],
  later: LaterChangeIndex,
  budget: AppliesToBudget,
): LaterChanges | undefined {
  const start = later.firstAfter(stalenessSince(knowledge));
  const coverage: PatternCoverage[] = [];
  for (const pattern of patterns) {
    const covered = later.coverage(pattern, budget);
    if (!covered) return undefined;
    coverage.push(covered);
  }
  const touched = new Set<number>();
  for (const { sessions } of coverage) {
    const from = lowerBound(sessions, start);
    if (!chargeAppliesTo(budget, sessions.length - from + 1)) return undefined;
    for (let at = from; at < sessions.length; at += 1) {
      touched.add(sessions[at]!);
    }
  }
  for (const id of [knowledge.sessionId, knowledge.lastConfirmedSessionId]) {
    const excludedIndex = id ? later.indexOfSession(id) : undefined;
    if (excludedIndex !== undefined) touched.delete(excludedIndex);
  }
  return { coverage, touched };
}

function coveredPaths(
  later: LaterChangeIndex,
  sessionIndex: number,
  coverage: readonly PatternCoverage[],
  budget: AppliesToBudget,
): string[] | undefined {
  const session = later.sessions[sessionIndex]!;
  if (!chargeAppliesTo(budget, session.files.length * coverage.length + 1)) return undefined;
  return session.files.filter((_, index) => {
    const pathId = session.pathIds[index]!;
    return pathId >= 0 && coverage.some(({ paths: covered }) => covered.has(pathId));
  });
}

function coveredBy(coverage: readonly PatternCoverage[]): (pathId: number) => boolean {
  return (pathId) => coverage.some(({ paths }) => paths.has(pathId));
}

/** Labels only: `undefined` when the budget ran out, and it never changes what is flagged. */
function splitLaterSessions(
  { coverage, touched }: LaterChanges,
  patterns: readonly string[],
  text: KnowledgeText,
  later: LaterChangeIndex,
  contexts: PathContext[],
  budget: AppliesToBudget,
): LaterSplit | undefined {
  const isCovered = coveredBy(coverage);
  const focused = [...touched].filter((sessionIndex) => !later.isBroad(sessionIndex));
  const focusedPaths = new Set<number>();
  for (const sessionIndex of focused) {
    const { pathIds } = later.sessions[sessionIndex]!;
    if (!chargeAppliesTo(budget, pathIds.length * coverage.length + 1)) return undefined;
    for (const pathId of pathIds) if (pathId >= 0 && isCovered(pathId)) focusedPaths.add(pathId);
  }
  const plain: string[] = [];
  for (const pattern of patterns) {
    const isGlob = classifyAppliesTo(pattern, budget);
    if (isGlob === undefined || !chargeAppliesTo(budget, pattern.length + 1)) return undefined;
    if (!isGlob) plain.push(pattern);
  }
  const mentions = mentionSetOf(text, plain, contexts, budget);
  if (!mentions) return undefined;
  const pathIds = [...focusedPaths];
  const flags = directFlags(
    mentions,
    pathIds.map((pathId) => later.pathOf(pathId)),
    true,
    budget,
  );
  if (!flags) return undefined;
  const directPaths = new Set(pathIds.filter((_, index) => flags[index]));
  const direct = new Set<number>();
  for (const sessionIndex of focused) {
    if (later.sessions[sessionIndex]!.pathIds.some((pathId) => directPaths.has(pathId))) direct.add(sessionIndex);
  }
  return { focused, direct };
}

/** "unchecked" when the budget ran out: a partial comparison can neither prove nor rule out staleness. */
function knowledgeStaleness(
  knowledge: StalenessSubject,
  { patterns, skipped }: ItemPatterns,
  later: LaterChangeIndex,
  window: BreadthWindow,
  budget: AppliesToBudget,
): StalenessSignals | "unchecked" | undefined {
  if (skipped || budget.exhausted) {
    return "unchecked";
  }
  if (patterns.length === 0) {
    return undefined;
  }
  const changes = laterChanges(knowledge, patterns, later, budget);
  if (!changes) return "unchecked";
  const { coverage, touched } = changes;
  let broadSessions = 0;
  let focusedTouched = 0;
  let firstIndex = Number.POSITIVE_INFINITY;
  for (const sessionIndex of touched) {
    if (later.isBroad(sessionIndex)) {
      broadSessions += 1;
    } else {
      focusedTouched += 1;
      if (sessionIndex < firstIndex) {
        firstIndex = sessionIndex;
      }
    }
  }
  const broadChangesSince = broadSessions > 0 ? { broadChangesSince: broadSessions } : {};
  if (focusedTouched === 0) {
    return broadSessions > 0 ? broadChangesSince : undefined;
  }
  const session = later.sessions[firstIndex]!;
  const paths = coveredPaths(later, firstIndex, coverage, budget);
  if (!paths) return "unchecked";
  const windowTouched = touchedInWindow(later, coverage, window, budget);
  if (windowTouched === undefined) return "unchecked";
  const appliesToBreadth = appliesToBreadthOf(windowTouched, window.sessions);
  return {
    possiblyStale: {
      sessionId: session.id,
      sessionTitle: session.title,
      completedAt: session.completedAt,
      paths: paths.slice(0, 5),
      sessionCount: focusedTouched,
      reason: isBroadAppliesTo(windowTouched, window.sessions) ? "broad_applies_to" : "applies_to_changed",
      ...(appliesToBreadth ? { appliesToBreadth } : {}),
    },
    ...broadChangesSince,
  };
}

/** Read one row at a time: one .all() of 5,000 Sessions of 50 x 100 characters took 433 ms and 235 MB. */
function loadLaterSessions(
  db: DatabaseSync,
  projectId: string,
  since: string,
  contexts: PathContext[],
  history: AppliesToBudget,
): LaterChangeIndex | undefined {
  const floor = db
    .prepare(
      `SELECT completed_at, id FROM sessions
       WHERE project_id = ? AND voided_at IS NULL AND ${FOCUSED_SESSION_SQL}
       ORDER BY completed_at DESC, id DESC
       LIMIT 1 OFFSET ?`,
    )
    .get(projectId, BREADTH_SCAN_LIMIT - 1) as { completed_at: string; id: string } | undefined;
  const rows = db
    .prepare(
      `SELECT id, title, completed_at,
              CASE WHEN octet_length(changed_files_json) <= ${MAX_STORED_CHANGED_FILES_JSON_BYTES}
                   THEN changed_files_json END AS changed_files_json
       FROM sessions
       WHERE project_id = ? AND voided_at IS NULL
         AND (completed_at > ? OR (${FOCUSED_SESSION_SQL} AND (completed_at, id) >= (?, ?)))
       ORDER BY completed_at ASC, id ASC`,
    )
    .iterate(projectId, since, floor?.completed_at ?? "", floor?.id ?? "") as Iterable<{
    id: string;
    title: string;
    completed_at: string;
    changed_files_json: string | null;
  }>;
  const index = new LaterChangeIndex(contexts, history);
  for (const row of rows) {
    if (!index.add(row.id, row.title, row.completed_at, row.changed_files_json)) return undefined;
  }
  return index;
}

function computeStaleness(
  db: DatabaseSync,
  byProject: Map<string, StalenessSubject[]>,
  limits: ReturnType<typeof stalenessUnitLimits>,
): Map<string, StalenessSignals | "unchecked"> {
  const staleness = new Map<string, StalenessSignals | "unchecked">();
  const history = createAppliesToBudget(limits.history);
  const budget = createAppliesToBudget(limits.match);
  const labelBudget = createAppliesToBudget(limits.match);
  for (const [projectId, group] of byProject) {
    const project = projectOf(db, projectId);
    const contexts = project ? [{ name: project.name, rootPath: project.rootPath }] : [];
    const earliest = group.map(stalenessSince).reduce((min, since) => (since < min ? since : min));
    const later = loadLaterSessions(db, projectId, earliest, contexts, history);
    if (!later) {
      for (const item of group) staleness.set(item.id, "unchecked");
      continue;
    }
    // Patterns first, so the index knows how many it will resolve (one or two skip the segment index).
    const prepared = group.map((item) => itemPatterns(item, contexts, budget));
    const window = breadthWindowOf(later);
    later.expect(new Set(prepared.flatMap(({ patterns }) => patterns)).size);
    group.forEach((item, index) => {
      const result = knowledgeStaleness(item, prepared[index]!, later, window, budget);
      if (result) {
        staleness.set(item.id, result);
      }
    });
    labelStaleness(db, group, prepared, staleness, later, contexts, labelBudget);
  }
  return staleness;
}

/** Adds the direct and area counts to what is already flagged; the flags themselves are never touched. */
function labelStaleness(
  db: DatabaseSync,
  group: readonly StalenessSubject[],
  prepared: readonly ItemPatterns[],
  staleness: Map<string, StalenessSignals | "unchecked">,
  later: LaterChangeIndex,
  contexts: PathContext[],
  budget: AppliesToBudget,
): void {
  const flagged = group.filter((item) => {
    const signals = staleness.get(item.id);
    return signals !== undefined && signals !== "unchecked" && signals.possiblyStale !== undefined;
  });
  if (flagged.length === 0) return;
  const texts = new Map<string, KnowledgeText>();
  for (const row of knowledgeTextRows(
    db,
    flagged.map((item) => item.id),
  ))
    texts.set(row.id, row);
  group.forEach((item, index) => {
    const signals = staleness.get(item.id);
    const text = texts.get(item.id);
    if (!signals || signals === "unchecked" || !signals.possiblyStale || !text) return;
    const changes = laterChanges(item, prepared[index]!.patterns, later, budget);
    const split = changes && splitLaterSessions(changes, prepared[index]!.patterns, text, later, contexts, budget);
    if (!split) return;
    staleness.set(item.id, {
      ...signals,
      possiblyStale: {
        ...signals.possiblyStale,
        directSessions: split.direct.size,
        areaSessions: split.focused.length - split.direct.size,
      },
    });
  });
}

const subjectOf = (row: Row): Subject => ({
  id: row.id,
  projectId: row.project_id,
  ...(row.session_id ? { sessionId: row.session_id } : {}),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  appliesTo: parseJson<string[]>(row.applies_to_json ?? null, []),
  ...(row.last_confirmed_at ? { lastConfirmedAt: row.last_confirmed_at } : {}),
  ...(row.last_confirmed_session_id ? { lastConfirmedSessionId: row.last_confirmed_session_id } : {}),
  ...(row.review_json
    ? { review: parseJson<KnowledgeReview>(row.review_json, { reason: "contradicted", at: "" }) }
    : {}),
});

/**
 * Those of `ids` in one project that 1.7.36 listed as in doubt. One the shared budget left unchecked is compared by
 * itself, as that release's check of a single choice did.
 */
export function releasedKnowledgeInDoubt(
  db: DatabaseSync,
  projectId: string,
  ids: readonly string[],
): ReleasedKnowledge[] {
  const subjects = (
    db
      .prepare(
        `SELECT k.id, k.project_id, k.session_id, k.created_at, k.updated_at, k.applies_to_json, k.last_confirmed_at,
           k.last_confirmed_session_id, k.review_json
         FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
         WHERE k.project_id = ? AND k.status = 'active'`,
      )
      .all(idListJson(ids), projectId) as unknown as Row[]
  ).map(subjectOf);
  const limits = stalenessUnitLimits();
  const compared = subjects.filter((subject) => subject.appliesTo.length > 0);
  const staleness =
    compared.length > 0
      ? computeStaleness(db, new Map([[projectId, compared]]), limits)
      : new Map<string, StalenessSignals | "unchecked">();
  if (compared.length > 1)
    for (const subject of compared) {
      if (staleness.get(subject.id) !== "unchecked") continue;
      const alone = computeStaleness(db, new Map([[projectId, [subject]]]), limits).get(subject.id);
      if (alone) staleness.set(subject.id, alone);
      else staleness.delete(subject.id);
    }
  return subjects.flatMap(({ id, updatedAt, review }) => {
    const found = staleness.get(id);
    const possiblyStale = found && found !== "unchecked" ? found.possiblyStale : undefined;
    return review || possiblyStale
      ? [{ id, updatedAt, ...(review ? { review } : {}), ...(possiblyStale ? { possiblyStale } : {}) }]
      : [];
  });
}
