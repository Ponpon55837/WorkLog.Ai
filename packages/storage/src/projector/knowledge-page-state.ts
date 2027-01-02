/*
 * The state of every Knowledge page (#659). With, for a page p of project P,
 *
 *   R(P)  = the readable Sessions of P
 *   seen(p) = the readable Sessions at or before p's position, less those of them that wait again (`late`)
 *   n(p)  = R(P) − seen(p) = the Sessions after the position + the ones before it that arrived late or came back
 *
 * a page waits for new work ⟺ n(p) ≥ 3 ⟺ seen(p) ≤ R(P) − 3. A Session after every position changes R only, one row, and
 * the pages it makes wait are one range of the index on `seen`: a finalize never visits the pages of its project.
 * `reason` of a page's row is the first one it needs an update for, none when it needs no update, and
 * `knowledge_page_counts` the totals; both follow the rows by their differences. A page and a project are their
 * `walk_seq`; the ids are there because a row is found by them once the facts no longer have it.
 */
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "../database-schema.js";
import {
  arrivalWaits,
  mayReturn,
  NOT_IN_PROGRESS,
  parseBasis,
  readPageBasis,
  returnsUnder,
  type PagePoint,
  type ReviewBasis,
  type SessionFiles,
} from "../knowledge-page-progress.js";
import { NEWEST_REQUEST_SQL } from "../knowledge-page-requests.js";
import { baselineOf, parseMarks, sourceNeedsCheck } from "../knowledge-page-source-marks.js";
import { prepared, rebound, type PrepareOnce } from "../prepared-statements.js";
import { byIdList, idListJson, PROJECT_COLUMN_SQL } from "../query/single-candidate.js";
import {
  citedSessionIds,
  citingSections,
  unreadablePageFields,
  type StoredKnowledgePageSection,
} from "../knowledge-page-row.js";
import { ReadableSessions, type ReadableSession } from "./readable-sessions.js";
import {
  projectionStanding,
  unreadableReason,
  type Derived,
  type EntityRef,
  type OwnerBatch,
  type ProjectionDefinition,
  type ProjectionRow,
} from "./projector.js";
import { KeptCountError } from "./row-difference.js";

/** A page needs an update from this many Sessions that wait for it. */
const NEW_WORK_THRESHOLD = 3;

/** Why a page needs an update, the first that holds; a smaller number is asked for first. */
const WAITING_REASONS = { requested: 0, sourceCheck: 3, newWork: 4 } as const;

/** `knowledge_page_state` less `reason`, which `onDifference` writes. */
export interface StateRow {
  readonly walk_seq: number;
  readonly page_id: string;
  readonly project: number;
  readonly seen: number | null;
  readonly late: number;
  readonly apart: number;
  readonly stale: number;
  readonly requested_at: number | null;
  readonly saved_at: number;
}

interface PageFacts {
  id: string;
  project_id: string;
  project: number;
  sections_json: string;
  version: number;
  sourced_through: string | null;
  update_requested_at: string | null;
  /** When its current text was saved; a page never written has none, and its creation stands for it. */
  saved_at: string;
  covered_through_completed_at: string | null;
  covered_through_session_id: string | null;
  reviewed_through_revision: number;
  review_basis_json: string | null;
  source_marks_json: string | null;
  walk_seq: number;
}

type Sections = readonly StoredKnowledgePageSection[] | "unreadable";

const READABLE = `voided_at IS NULL AND ${NOT_IN_PROGRESS}`;

const READABLE_OF_PROJECT = `FROM ${throughIndex("idx_sessions_readable", "sessions")}
    WHERE project_id = ? AND ${READABLE}`;

const TRACKED_NUMBER_SQL = "(SELECT walk_seq FROM projects WHERE id = ? AND status = 'tracked')";

/** The readable Sessions of a project, or those after a position, up to `atMost`. O(those), in the index alone. */
export function countReadable(db: DatabaseSync, projectId: string, after?: PagePoint, atMost?: number): number {
  const [where, values] = !after
    ? ["", []]
    : after.id === undefined
      ? ["AND completed_at > ?", [after.completedAt]]
      : ["AND (completed_at, id) > (?, ?)", [after.completedAt, after.id]];
  const [sql, limit] =
    atMost === undefined
      ? [`SELECT COUNT(*) AS count ${READABLE_OF_PROJECT} ${where}`, []]
      : [`SELECT COUNT(*) AS count FROM (SELECT 1 ${READABLE_OF_PROJECT} ${where} LIMIT ?)`, [atMost]];
  return (prepared(db, sql).get(projectId, ...values, ...limit) as { count: number }).count;
}

interface Passed {
  readonly rank: number;
  readonly late: number;
  readonly apart: number;
}

/** What `judged` Sessions are to a page, given their files: see `passedSessions`. O(judged). */
function judge(
  judged: readonly ReadableSession[],
  files: ReadonlyMap<string, SessionFiles>,
  {
    basis,
    before,
    reviewed,
    position,
  }: { basis: ReviewBasis; before: ReviewBasis | undefined; reviewed: number; position: PagePoint },
): Omit<Passed, "rank"> {
  const cited = new Set(basis.cited);
  const waits = arrivalWaits(basis, position);
  const returns = returnsUnder(basis, before);
  let late = 0;
  let apart = 0;
  for (const { id, completed_at: completedAt, receipt_revision: e } of judged) {
    const own = files.get(id);
    if (e <= reviewed) late += returns(id, own).possible ? 1 : 0;
    else if (waits({ id, completedAt }, own)) late += 1;
    else if (!cited.has(id)) apart += 1;
  }
  return { late, apart };
}

/**
 * Of the readable Sessions at or before the position, `rank` of them: `late` wait for the page again and `apart` are
 * arrivals from before its instant that no file and no link ties to a source. With e the revision of a Session's receipt,
 * r the reviewed revision, N the basis now and W the stored one with its horizon h:
 *
 *   late  = |{e > r ∧ waits(N)}| + |{h < e ≤ r ∧ candidate(N) ∧ ¬candidate(W)}|     waits: `arrivalWaits`
 *   apart = |{e > r ∧ uncited ∧ ¬waits(N)}|
 *
 * Cost: the Sessions with e > r, or e > h when some Session can come back, and their files. Undefined while a part of
 * those files is still to be read.
 */
function passedSessions(
  db: DatabaseSync,
  page: PageFacts,
  sections: Sections,
  position: PagePoint,
): Passed | undefined {
  const sessions = ReadableSessions.of(db, page.project_id);
  const rank = sessions.rank(position);
  if (page.version === 0) return { rank, late: 0, apart: 0 };
  const reviewed = page.reviewed_through_revision;
  const { basis } = readPageBasis(db, page.project_id, sections);
  const before = parseBasis(page.review_basis_json);
  const horizon = before && mayReturn(basis, before) ? (before.h ?? -Infinity) : Infinity;
  const judged = sessions.receivedAfter(Math.min(reviewed, horizon), rank);
  const files = sessions.filesOf((basis.lack || basis.unknown) && horizon === Infinity ? [] : judged);
  if (!files) return undefined;
  return { rank, ...judge(judged, files, { basis, before, reviewed, position }) };
}

/** The write order of each cited Session's content; a Session that is not in the project has none. */
function citedSessions(db: DatabaseSync, page: PageFacts, cited: readonly string[]): Map<string, number> {
  if (cited.length === 0) return new Map();
  const rows = db
    .prepare(
      `SELECT s.id, s.content_seq FROM ${byIdList("idx_sessions_id_project", "s")}
       ON s.id = ids.value AND s.project_id = ${rebound()}`,
    )
    .all(idListJson(cited), page.project_id) as Array<{ id: string; content_seq: number }>;
  return new Map(rows.map((row) => [row.id, row.content_seq]));
}

/**
 * The cited Sessions whose change asks for the page again. One deleted for good never comes back, and no derived row may
 * name it; one that is only absent may still arrive by an import. Cost: the deletions ever made, when a source is absent.
 */
function followedSources(db: DatabaseSync, cited: readonly string[], present: ReadonlyMap<string, number>): string[] {
  const absent = cited.filter((id) => !present.has(id));
  if (absent.length === 0) return [...cited];
  const rows = db
    .prepare(
      `SELECT session_id FROM session_deletion_audit
       WHERE session_id IN (SELECT value FROM json_each(?))`,
    )
    .all(idListJson(absent)) as Array<{ session_id: string }>;
  const gone = new Set(rows.map((row) => row.session_id));
  return cited.filter((id) => !gone.has(id));
}

/**
 * Whether some section cites a Session that is not there, has no known baseline, or changed since the section knew it.
 * Sections or a basis that nobody can read cannot say that none does.
 */
function needsSourceCheck(page: PageFacts, sections: Sections, present: ReadonlyMap<string, number>): boolean {
  if (sections === "unreadable" || unreadablePageFields(page).needsReview) return true;
  const marks = parseMarks(page.source_marks_json);
  return sections.some((section, index) =>
    section.sourceSessionIds.some((id) => {
      const at = present.get(id);
      return at === undefined || !baselineOf(section, page.sourced_through) || sourceNeedsCheck(marks[index], id, at);
    }),
  );
}

function derivePage(db: DatabaseSync, id: string): Derived {
  const page = db
    .prepare(
      `SELECT k.id, k.project_id, ${PROJECT_COLUMN_SQL("k", "walk_seq")} AS project, k.sections_json, k.version, k.sourced_through,
         ${NEWEST_REQUEST_SQL("k.id")} AS update_requested_at,
         COALESCE((SELECT v.created_at FROM knowledge_page_versions v WHERE v.page_id = k.id AND v.version = k.version),
           k.created_at) AS saved_at,
         k.covered_through_completed_at, k.covered_through_session_id, k.reviewed_through_revision, k.review_basis_json,
         k.source_marks_json, k.walk_seq
       FROM knowledge_pages k WHERE k.id = ?`,
    )
    .get(id) as PageFacts | undefined;
  if (!page) return { rows: { knowledge_page_state: [], knowledge_page_sources: [] } };
  const sections = citingSections(page);
  // Its counts and its check wait for no source: every Session may matter to it until its sections can be read.
  const cited = sections === "unreadable" ? [] : citedSessionIds(sections);
  const position: PagePoint | undefined =
    page.covered_through_completed_at === null
      ? undefined
      : { completedAt: page.covered_through_completed_at, id: page.covered_through_session_id ?? undefined };
  const passed = position ? passedSessions(db, page, sections, position) : { rank: 0, late: 0, apart: 0 };
  if (!passed) return { rows: {}, unfinished: true };
  const { rank, late, apart } = passed;
  const present = citedSessions(db, page, cited);
  return {
    rows: {
      knowledge_page_state: [
        {
          walk_seq: page.walk_seq,
          page_id: page.id,
          project: page.project,
          seen: position ? rank - late : null,
          late,
          apart,
          stale: needsSourceCheck(page, sections, present) ? 1 : 0,
          requested_at: page.update_requested_at === null ? null : Date.parse(page.update_requested_at),
          saved_at: Date.parse(page.saved_at),
        },
      ],
      knowledge_page_sources: followedSources(db, cited, present).map((session_id) => ({
        page_id: page.id,
        session_id,
      })),
    },
  };
}

function deriveProject(db: DatabaseSync, id: string): Derived {
  const known = db.prepare("SELECT walk_seq FROM projects WHERE id = ?").get(id) as { walk_seq: number } | undefined;
  return {
    rows: {
      knowledge_page_projects: known
        ? [{ project: known.walk_seq, project_id: id, readable: countReadable(db, id) }]
        : [],
    },
  };
}

/** Every project, then every page. A position is the kind of the last owner and its id. */
function enumerate(db: DatabaseSync, after: string | null, limit: number): OwnerBatch {
  const kind = after?.[0] ?? "a";
  const from = after?.slice(1) ?? "";
  const [table, type] = kind === "a" ? ["projects", "page_project"] : ["knowledge_pages", "knowledge_page"];
  const ids = db
    .prepare(`SELECT id FROM ${table} WHERE id > ? ORDER BY id LIMIT ${rebound()}`)
    .all(from, limit) as Array<{
    id: string;
  }>;
  const next = ids.length === limit ? `${kind}${ids.at(-1)!.id}` : kind === "a" ? "b" : null;
  if (next === null) ReadableSessions.release(db);
  return { owners: ids.map(({ id }) => ({ type: type!, id })), next };
}

/** The pages of a project (`page_inputs`), or the pages that cite a Session (`page_source`). */
function expand(db: DatabaseSync, { type, id }: EntityRef, after: string | null, limit: number): OwnerBatch {
  const [from, start] =
    type === "page_source"
      ? [
          `SELECT k.page_id AS id, k.page_id AS position FROM ${throughIndex("idx_knowledge_page_sources_session", "k")}
           WHERE k.session_id = ${rebound()} AND k.page_id > ?`,
          after ?? "",
        ]
      : [
          `SELECT k.id, k.walk_seq AS position FROM ${throughIndex("idx_knowledge_pages_project_walk", "k")}
           WHERE k.project_id = ${rebound()} AND k.walk_seq > ?`,
          Number(after ?? 0),
        ];
  const ids = db.prepare(`${from} ORDER BY position LIMIT ${rebound()}`).all(id, start, limit) as Array<{
    id: string;
    position: string | number;
  }>;
  const next = ids.length === limit ? String(ids.at(-1)!.position) : null;
  if (next === null) ReadableSessions.release(db);
  return { owners: ids.map((page) => ({ type: "knowledge_page", id: page.id })), next };
}

const lostBy = (table: string) => new KeptCountError(table, "knowledge_page_state");

/** Every page that waits is one of the pages, so 0 <= waiting <= pages; a count outside is a `KeptCountError`. */
function count(prepare: PrepareOnce, project: number, pages: number, waiting: number): void {
  if (pages === 0 && waiting === 0) return;
  const now = prepare(
    `INSERT INTO knowledge_page_counts (project, pages, waiting) VALUES (?, ?, ?)
     ON CONFLICT (project) DO UPDATE SET pages = pages + excluded.pages, waiting = waiting + excluded.waiting
     RETURNING pages, waiting`,
  ).get(project, pages, waiting) as { pages: number; waiting: number };
  if (now.waiting < 0 || now.waiting > now.pages) throw lostBy("knowledge_page_counts");
  if (now.pages === 0) prepare("DELETE FROM knowledge_page_counts WHERE project = ?").run(project);
}

/** Why a page of a project with `readable` Sessions waits, if it does. */
function waitingReason(page: StateRow, readable: number): number | null {
  if (page.requested_at !== null) return WAITING_REASONS.requested;
  if (page.stale === 1) return WAITING_REASONS.sourceCheck;
  return page.seen !== null && page.seen <= readable - NEW_WORK_THRESHOLD ? WAITING_REASONS.newWork : null;
}

/** Each row its reason, in the stead of the one the row it replaces had: another one there is a `KeptCountError`. */
function followPages(prepare: PrepareOnce, removed: readonly StateRow[], added: readonly StateRow[]): void {
  const readableOf = prepare("SELECT readable FROM knowledge_page_projects WHERE project = ?");
  const reasonOf = (page: StateRow) =>
    waitingReason(page, (readableOf.get(page.project) as { readable: number } | undefined)?.readable ?? 0);
  const held = new Map<number, number | null>();
  for (const page of removed) {
    const reason = reasonOf(page);
    held.set(page.walk_seq, reason);
    count(prepare, page.project, -1, reason === null ? 0 : -1);
  }
  const write = prepare("UPDATE knowledge_page_state SET reason = ? WHERE walk_seq = ? AND reason IS ?");
  for (const page of added) {
    const reason = reasonOf(page);
    if (write.run(reason, page.walk_seq, held.get(page.walk_seq) ?? null).changes !== 1) throw lostBy("reason");
    count(prepare, page.project, 1, reason === null ? 0 : 1);
  }
}

/**
 * R moved from r to r′: the pages with r − 3 < seen ≤ r′ − 3 start to wait for new work, those with r′ − 3 < seen ≤ r − 3
 * stop, unless they wait for another reason: `reason` is that of the row, so it alone tells. Cost: the pages in the range between the two bounds.
 */
function followReadable(
  prepare: PrepareOnce,
  removed: readonly { project: number; readable: number }[],
  added: readonly { project: number; readable: number }[],
): void {
  const { project } = (added[0] ?? removed[0])!;
  const was = (removed[0]?.readable ?? 0) - NEW_WORK_THRESHOLD;
  const is = (added[0]?.readable ?? 0) - NEW_WORK_THRESHOLD;
  const more = is >= was;
  const [from, to] = more ? [null, WAITING_REASONS.newWork] : [WAITING_REASONS.newWork, null];
  const { changes } = prepare(
    `UPDATE knowledge_page_state SET reason = ? WHERE walk_seq IN (
       SELECT p.walk_seq FROM ${throughIndex("idx_knowledge_page_state_seen", "p")}
       WHERE p.project = ? AND p.seen > ? AND p.seen <= ? AND p.reason IS ?)`,
  ).run(to, project, Math.min(was, is), Math.max(was, is), from);
  count(prepare, project, 0, more ? Number(changes) : -Number(changes));
}

function forgetProject(db: DatabaseSync, project: number): void {
  db.prepare(
    `DELETE FROM knowledge_page_sources WHERE page_id IN (SELECT page_id FROM knowledge_page_state WHERE project = ?)`,
  ).run(project);
  for (const table of ["knowledge_page_state", "knowledge_page_projects", "knowledge_page_counts"])
    db.prepare(`DELETE FROM ${table} WHERE project = ?`).run(project);
}

export const KNOWLEDGE_PAGE_STATE: ProjectionDefinition = {
  name: "knowledge_page_state",
  version: 3,
  entityTypes: ["knowledge_page", "page_project", "page_inputs", "page_source"],
  tables: ["knowledge_page_state", "knowledge_page_sources", "knowledge_page_projects"],
  aggregates: ["knowledge_page_counts"],
  maintained: { knowledge_page_state: ["reason"] },
  sourceKeys: { knowledge_page: ["page_id"], page_project: ["project_id"] },
  ownedTables: {
    knowledge_page: ["knowledge_page_state", "knowledge_page_sources"],
    page_project: ["knowledge_page_projects"],
  },
  namedIn: { session: { table: "knowledge_page_sources", column: "session_id", group: "page_source" } },
  derive: (db, { type, id }) => (type === "page_project" ? deriveProject(db, id) : derivePage(db, id)),
  projectOf: {
    knowledge_page: "SELECT project_id FROM knowledge_pages WHERE id = ?",
    page_project: "SELECT id AS project_id FROM projects WHERE id = ?",
  },
  enumerate,
  expand,
  onDifference(_db, table, removed, added, prepare) {
    const rows = <Row>(list: readonly ProjectionRow[]) => list as unknown as readonly Row[];
    if (table === "knowledge_page_state") followPages(prepare, rows(removed), rows(added));
    else if (table === "knowledge_page_projects") followReadable(prepare, rows(removed), rows(added));
  },
  forgetProject,
};

/** The types of the changes that can move a row of `knowledge_page_state`; `page_project` moves R alone. */
const PAGE_ROW_TYPES = KNOWLEDGE_PAGE_STATE.entityTypes.filter((type) => type !== "page_project");

/**
 * Whether some page of a tracked project waits, from the facts of now though R(P) is not kept up: undefined where the
 * rows of the pages themselves may be old. In the caller's read transaction. n(p) = R(P) − seen(p) is largest for the
 * page p* with the least `seen`, and it is also what is after p* and what of its past waits again, so
 *
 *   some page waits ⟺ some page is requested or stale ∨ after(p*) + late(p*) >= 3
 *
 * and `after` is read up to the threshold only. Cost: two seeks and at most three index entries, whatever P holds.
 */
export function somePageWaitsNow(db: DatabaseSync, projectId: string): boolean | undefined {
  const standing = projectionStanding(db, { projection: KNOWLEDGE_PAGE_STATE, types: PAGE_ROW_TYPES });
  if (unreadableReason(standing, KNOWLEDGE_PAGE_STATE) || standing!.behind) return undefined;
  const asked = prepared(
    db,
    `SELECT 1 FROM ${throughIndex("idx_knowledge_page_state_project_waiting", "st")}
     WHERE st.project = ${TRACKED_NUMBER_SQL} AND st.reason < ${WAITING_REASONS.newWork} LIMIT 1`,
  ).get(projectId);
  if (asked) return true;
  const furthest = prepared(
    db,
    `SELECT st.late, k.covered_through_completed_at AS completedAt, k.covered_through_session_id AS id
     FROM ${throughIndex("idx_knowledge_page_state_seen", "st")}
     CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_pages_1", "k")} ON k.id = st.page_id
     WHERE st.project = ${TRACKED_NUMBER_SQL} AND st.seen IS NOT NULL ORDER BY st.seen LIMIT 1`,
  ).get(projectId) as { late: number; completedAt: string; id: string | null } | undefined;
  if (!furthest) return false;
  const missing = NEW_WORK_THRESHOLD - furthest.late;
  const position = { completedAt: furthest.completedAt, id: furthest.id ?? undefined };
  return missing <= 0 || countReadable(db, projectId, position, missing) === missing;
}
